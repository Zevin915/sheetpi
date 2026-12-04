#!/usr/bin/env python3
"""SheetPi 语音助手运行验证探针（2026-11-25 起，独立于 e2e.py）。

静音与隐私（默认模式）：
    - 浏览器一律经 audit-tools/probes/harness.py 的 launch_chrome（--mute-audio）启动；
      叠加 --use-fake-device-for-media-stream --use-fake-ui-for-media-stream，
      凡是走到 getUserMedia 的测试都不碰真实麦克风。
    - 页面加载前注入 VOICE_STUB：假麦克风流（可按脚本“说话”：VC.say / VC.quiet）、
      AudioContext/节点连接记录层、fetch 拦截（/v1/tools/tts、/v1/tools/asr、/user/balance、
      /chat/completions 返回假数据并记录请求；识别结果按 VC.asrQueue 依次返回；聊天回复可按
      VC.chatScripts 里的剧本回放 SSE 流式响应）、speechSynthesis 记录层（不真念）、
      能扣住授权请求的开关（VC.gumHoldOn / VC.gumRelease，V18 用）、能让播报“停住”的开关
      （VC.flags.holdAudio + VC.endAudio()，打断用例用）。
    - 还留着一份假的 SpeechRecognition 构造器，只用来断言“页面从头到尾没有构造过它”
      （各探针的 noBrowserRecognition）：2026-11-26 起识别全部走 DeepSeek。
    - 绝不调用真实 DeepSeek 接口：Key 用假 Key（sk-voice-probe-fake…）+ fetch 拦截。
    - 2026-11-30 起实时对话不再经本机语音网关（voice-gateway、令牌、8787 全部删除），
      「实时」和「自动」一样走页面内监听（麦克风 → 断句 → DeepSeek 识别），只是多了三件事：
      播报期间不闭麦、能量超阈值即打断（barge-in）、模型还在写就按句先播。
      清单：V10_e2e8（端到端里的语音用例）、S1_plant_key（种假 Key）、V1 进出面板、V2 异常提示、
      V3/V3b 录音识别与 120 秒上限、V4 提示音上下文、V5 语音确认、V6 唤醒词、V7 自动对话、
      V8 播报、V9/V9b/V9c 实时对话（启动 / 打断与防自听 / 按句先播与忙时插话）、V11 状态灯、
      V12 主题对比度、V18 等麦克风授权期间被取消。

真实链路模式（V13–V17、V19，会花额度；V14/V19 的浏览器带 --mute-audio，不外放声音）：
    VOICE_PROBE_REAL=1 python3 voice_probe.py            # 默认跑 V13–V17、V19
    自写启动器：V13 不注入静音桩（其余用 LIVE_STUB 只记录不拦截）；一律不碰真实麦克风——
    输入是 DeepSeek 合成的话音（经 Chrome 的假麦克风播放音频文件）。
    Key 读 audit-tools/.work/real-model.env 的 SHEETPI_TEST_API_KEY（不打印、不写证据）。
    V13 真实播放与手势解锁（含“音频上下文没解锁时下一次点击恢复”）、
    V14 合成 → 识别环回（合成话音经假麦克风 → 实时对话 → 真实识别 → 文字进助手）、
    V15 自动对话 / V16 唤醒监听 / V17 麦克风按钮 的真实识别、
    V19 实时对话连续听两句话（两句合成话音先后识别、先后发送）。"""
import base64
import inspect
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import harness  # noqa: E402
from harness import failed_flags, probe  # noqa: E402

URL = os.environ.get("SHEETPI_URL", "http://localhost:5188/")
SHOT_DIR = Path(os.environ.get("VOICE_SHOT") or HERE.parent / "evidence" / "screenshots" / "voice")
RESULTS_DIR = Path(os.environ.get("PROBE_OUT") or HERE.parent / "evidence" / "results" / "voice")
REAL = os.environ.get("VOICE_PROBE_REAL") == "1"
CHROME = harness.CHROME

PROBES = {}

def probe(name):
    def deco(fn):
        PROBES[name] = fn
        return fn
    return deco


def vjs(body):
    """把探针主体包成 async IIFE（PRELUDE + 语音辅助函数）。"""
    return "(async () => {\n" + harness.PRELUDE + HELPERS + body + "\n})()"


# ---------------------------------------------------------------------------
# 注入脚本
# ---------------------------------------------------------------------------
VOICE_STUB = r"""
(() => {
  const VC = (window.__VC__ = {
    acCreated: [], acClosed: [], oscCreated: 0,
    srInstances: [], speakCalls: [], utterances: [], synthCancel: 0, synthResume: 0,
    fetchCalls: [], wsCreated: [], gumCalls: [], tracksStopped: 0,
    // 识别接口的桩按这个队列依次返回；空了用 flags.asrText
    asrQueue: [],
    // 聊天请求的流式剧本（按句先播 / 忙时插话用例）：排进去的请求按 SSE 回放，记入 chatReqs
    chatScripts: [], chatReqs: [],
    // 媒体播放：audioPauseCalls 记 pause 调用；holdAudio 打开时 play 不自动结束，由探针 endAudio() 放行
    audioPauseCalls: 0, heldAudio: null,
    endAudio() {
      const a = this.heldAudio; if (!a) return false;
      this.heldAudio = null;
      try { a.onended && a.onended(); a.dispatchEvent(new Event("ended")); } catch (e) {}
      return true;
    },
    // 假麦克风的输出控制：scripted=false 时是连续单音（录音识别的用例用）；VC.say() 会切到按脚本发声
    mic: { scripted: false, level: 0 }, gumLive: 0,
    // 模拟“授权弹窗还挂着”：gumHoldOn 打开时把请求扣住，等探针 gumRelease() 放行
    gumHoldOn: false, gumHeld: 0, gumPending: [],
    gumRelease(n = 1) { for (let i = 0; i < n && this.gumPending.length; i++) this.gumPending.shift().res(); },
    flags: (() => { try { return JSON.parse(localStorage.getItem("__vc_flags") || "{}"); } catch (e) { return {}; } })(),
    snap() { return { ac: this.acCreated.length, acClosed: this.acClosed.length, osc: this.oscCreated,
      sr: this.srInstances.length, speak: this.speakCalls.length, synthCancel: this.synthCancel,
      tts: this.fetchCalls.filter((c) => (c.url || "").includes("/v1/tools/tts")).length,
      asr: this.fetchCalls.filter((c) => (c.url || "").includes("/v1/tools/asr")).length,
      gum: this.gumCalls.length, ws: this.wsCreated.length }; },
    fireEnd(i) { const u = this.utterances[i]; if (u) { try { u.onend && u.onend({}); } catch (e) {} } },
  });
  window.__VC_FLAGS__ = VC.flags;
  const rid = (() => { let n = 0; return () => ++n; })();

  // ---- 假 getUserMedia：合成 MediaStream（AudioContext 抽水），幅度可调 ----
  const RealAC = window.AudioContext || window.webkitAudioContext;
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  async function fakeMicStream(amplitude) {
    VC.gumLive++;
    const ctx = new RealAC();
    const dest = ctx.createMediaStreamDestination();
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    let phase = 0;
    proc.onaudioprocess = (e) => {
      const out = e.outputBuffer.getChannelData(0);
      const a = VC.mic.scripted ? VC.mic.level : (typeof amplitude === "number" ? amplitude : 0.3);
      for (let i = 0; i < out.length; i++) out[i] = Math.sin(phase++ / 12) * a;
    };
    proc.connect(dest);
    const sink = ctx.createGain(); sink.gain.value = 0; proc.connect(sink); sink.connect(ctx.destination);
    const stream = dest.stream;
    stream.__vcPump = ctx;
    for (const t of stream.getTracks()) {
      const os = t.stop.bind(t);
      t.stop = () => { VC.tracksStopped++; VC.gumLive = Math.max(0, VC.gumLive - 1); try { ctx.close(); } catch (e) {} os(); };
    }
    return stream;
  }
  // 往假麦克风里“说”一声：level 的声音持续 ms 毫秒，然后安静；等安静满 tailMs 才算说完
  // （断句规则是静音 700ms 结束一段，tailMs 默认留够）
  VC.sayLog = [];
  VC.say = async (ms, level = 0.3, tailMs = 1100) => {
    VC.sayLog.push({ t: Date.now(), ms, level });
    VC.mic.scripted = true; VC.mic.level = level;
    await sleepMs(ms);
    VC.mic.level = 0;
    await sleepMs(tailMs);
  };
  VC.quiet = () => { VC.mic.scripted = true; VC.mic.level = 0; };

  // ---- AudioContext 记录层 + 节点连接记录（createOscillator 已被 harness 静音桩置空）----
  if (RealAC) {
    window.AudioContext = class extends RealAC {
      constructor(...a) { super(...a); this.__vc = { id: rid(), conns: [], oscs: 0 }; VC.acCreated.push(this); }
      close() { if (this.__vc) VC.acClosed.push(this.__vc.id); return super.close(); }
      createOscillator() { if (this.__vc) this.__vc.oscs++; VC.oscCreated++; return super.createOscillator(); }
    };
    const origConnect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (dest, ...rest) {
      try {
        const ctx = this.context;
        if (ctx && ctx.__vc) {
          const rec = { src: this.constructor.name, dest: dest && dest.constructor.name,
            gain: dest && dest.gain && typeof dest.gain.value === "number" ? dest.gain.value : null,
            toDestination: dest === ctx.destination };
          ctx.__vc.conns.push(rec);
        }
      } catch (e) {}
      return origConnect.call(this, dest, ...rest);
    };
  }

  // ---- 假 SpeechRecognition ----
  class FakeSR {
    constructor() {
      this.lang = ""; this.continuous = false; this.interimResults = false;
      this.startCount = 0; this.stopCount = 0; this.abortCount = 0; this.running = false;
      this.__id = rid(); VC.srInstances.push(this);
    }
    start() { this.startCount++; this.running = true; }
    stop() {
      this.stopCount++;
      if (this.running) { this.running = false; setTimeout(() => { try { this.onend && this.onend({}); } catch (e) {} }, 30); }
    }
    abort() { this.abortCount++; this.running = false; }
  }
  window.SpeechRecognition = FakeSR;
  window.webkitSpeechRecognition = FakeSR;

  // ---- speechSynthesis 记录层（不真念）----
  try {
    const s = window.speechSynthesis;
    if (s) {
      s.speak = function (u) {
        VC.speakCalls.push({ text: String(u && u.text || "").slice(0, 300), rate: u && u.rate, pitch: u && u.pitch,
          lang: u && u.lang, voice: (u && u.voice && u.voice.name) || null });
        VC.utterances.push(u);
        try { u && u.onstart && u.onstart({}); } catch (e) {}
      };
      const oc = s.cancel.bind(s); s.cancel = function () { VC.synthCancel++; return oc(); };
      const ors = s.resume.bind(s); s.resume = function () { VC.synthResume++; return ors(); };
    } else {
      window.speechSynthesis = {
        speak(u) { VC.speakCalls.push({ text: String(u && u.text || "") }); VC.utterances.push(u); },
        cancel() { VC.synthCancel++; }, resume() { VC.synthResume++; }, getVoices() { return []; }, addEventListener() {},
      };
    }
  } catch (e) {}

  // ---- 媒体播放：harness 已把 play 换成 resolve；默认补一发 onended 让 TTS 路径能走完。
  //      flags.holdAudio 打开时 play 不自动结束（播报“停住”，打断用例用），探针用 VC.endAudio() 放行 ----
  try {
    const op = HTMLMediaElement.prototype.play;
    const opPause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.play = function () {
      const p = Promise.resolve(op.call(this));
      if (VC.flags.holdAudio) { VC.heldAudio = this; return p; }
      p.then(() => setTimeout(() => { if (VC.heldAudio === this) return; try { this.onended && this.onended(); this.dispatchEvent(new Event("ended")); } catch (e) {} }, 40));
      return p;
    };
    HTMLMediaElement.prototype.pause = function () { VC.audioPauseCalls++; if (VC.heldAudio === this) VC.heldAudio = null; return opPause.call(this); };
  } catch (e) {}

  // ---- fetch 拦截：只动 api.deepseek.com；假数据；记录请求（不记完整 Key）----
  const realFetch = window.fetch.bind(window);
  function fakeWav() {
    const sr = 16000, n = 8000; const buf = new ArrayBuffer(44 + n * 2); const v = new DataView(buf);
    const w = (o, s2) => { for (let i = 0; i < s2.length; i++) v.setUint8(o + i, s2.charCodeAt(i)); };
    w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, "data"); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin(i / 18) * 9000), true);
    return new Uint8Array(buf);
  }
  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const entry = { url: url.replace(/^https:\/\/api\.deepseek\.com/, ""), method: (init && init.method) || "GET", t: Date.now() };
    const auth = init && init.headers && init.headers.Authorization;
    if (auth) entry.authHead = String(auth).slice(0, 10);
    if (url.includes("/user/balance")) {
      VC.fetchCalls.push(entry); entry.status = 200;
      return new Response(JSON.stringify({ balance_infos: [{ currency: "CNY", total_balance: "42.00",
        granted_balance: "0", topped_up_balance: "42.00" }], is_available: true }), { status: 200 });
    }
    if (url.includes("/v1/tools/tts")) {
      try { entry.body = JSON.parse(init && init.body || "null"); } catch (e) {}
      VC.fetchCalls.push(entry);
      if (VC.flags.ttsFail) { entry.status = 500; return new Response("tts down", { status: 500 }); }
      entry.status = 200;
      return new Response(fakeWav(), { status: 200, headers: { "Content-Type": "audio/wav" } });
    }
    if (url.includes("/v1/tools/asr")) {
      try {
        const fd = init && init.body;
        if (fd && typeof fd.entries === "function") {
          entry.form = {};
          for (const [k, v] of fd.entries()) entry.form[k] = v instanceof File ? { name: v.name, type: v.type, size: v.size } : String(v);
        }
      } catch (e) {}
      VC.fetchCalls.push(entry);
      if (VC.flags.asrFail) { entry.status = 500; return new Response("asr down", { status: 500 }); }
      entry.status = 200;
      entry.reply = VC.asrQueue.length ? VC.asrQueue.shift() : (VC.flags.asrText != null ? VC.flags.asrText : "给表头换个样式");
      // 模拟识别耗时，好观察“识别期间暂停监听”
      await new Promise((r) => setTimeout(r, 300));
      return new Response(JSON.stringify({ text: entry.reply }),
        { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("api.deepseek.com")) {
      VC.fetchCalls.push(entry); entry.status = 200; entry.chat = url.includes("/chat/completions");
      try { entry.chatBody = JSON.parse(init && init.body || "null"); } catch (e) {}
      // VC.chatScripts 里排着流式剧本时按 SSE 回放（按句先播 / 忙时插话的用例）：
      // 结构照真实接口（chat.completion.chunk 数据块），abort 时记录并停止放数据
      const script = (VC.chatScripts || []).shift();
      if (script && script.stream) {
        entry.stream = true; VC.chatReqs.push(entry);
        const lines = [];
        const chunk = (delta, finish) => lines.push("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: (entry.chatBody && entry.chatBody.model) || "deepseek-flash", choices: [{ index: 0, delta, finish_reason: finish ?? null }] }));
        chunk({ role: "assistant", content: "" });
        for (const piece of script.pieces) chunk({ content: piece });
        chunk({}, "stop");
        lines.push("data: [DONE]");
        const gap = script.gapMs ?? 300;
        const timers = [];
        const stopTimers = () => { for (const t of timers.splice(0)) clearTimeout(t); };
        let ctrl = null;
        const stream = new ReadableStream({
          start(c) {
            ctrl = c;
            const enc = new TextEncoder();
            lines.forEach((l, i) => timers.push(setTimeout(() => { try { c.enqueue(enc.encode(l + "\n\n")); } catch (e) {} }, i * gap)));
            timers.push(setTimeout(() => { entry.doneAt = Date.now(); try { c.close(); } catch (e) {} }, lines.length * gap + 30));
          },
          cancel() { entry.cancelled = true; stopTimers(); },
        });
        if (init && init.signal) {
          // 模拟网络语义：请求被中止时响应体跟着出错（自己拼的 ReadableStream 不会自动这样）
          const abortBody = () => { entry.aborted = true; entry.abortedAt = Date.now(); stopTimers(); try { ctrl && ctrl.error(new DOMException("The user aborted a request.", "AbortError")); } catch (e) {} };
          if (init.signal.aborted) abortBody();
          else init.signal.addEventListener("abort", abortBody, { once: true });
        }
        return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      // flags.chatJson：让“列出唤醒词同音写法”这类小请求按脚本返回（给一个 JS 数组或字符串）
      const content = VC.flags.chatJson != null ? (typeof VC.flags.chatJson === "string" ? VC.flags.chatJson : JSON.stringify(VC.flags.chatJson))
        : "（拦截到未预期的 DeepSeek 请求）";
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return realFetch(input, init);
  };

  // ---- WebSocket：实时对话（2026-11-30 起）不再有任何连接。仍然包一层记录：
  //      页面只要新建 WebSocket 就记下 URL（断言用）；dev server 的 HMR 走真构造器；
  //      万一回归出 8787 之类的连接，一律打桩自灭，绝不外连 ----
  const RealWS = window.WebSocket;
  class FakeWS {
    constructor(url) {
      this.url = String(url); this.readyState = 3;
      setTimeout(() => { try { this.onerror && this.onerror(new Event("error")); this.onclose && this.onclose({}); } catch (e) {} }, 0);
    }
    send() {} close() {}
  }
  window.WebSocket = function (url, protos) {
    const u = String(url);
    if (u.includes(":8787")) { const f = new FakeWS(u); VC.wsCreated.push(f); return f; }
    VC.wsCreated.push({ url: u, hmr: true });     // 只记录（Vite HMR 等），不拦
    return new RealWS(u, protos);
  };
  window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0; window.WebSocket.CLOSING = 2; window.WebSocket.CLOSED = 3;

  // ---- getUserMedia 拦截 ----
  try {
    const md = navigator.mediaDevices;
    if (md && md.getUserMedia) {
      const origGum = md.getUserMedia.bind(md);
      md.getUserMedia = async (constraints) => {
        VC.gumCalls.push({ constraints: JSON.parse(JSON.stringify(constraints || {})) });
        const f = VC.flags;
        if (f.gumReject === "NotAllowed") throw new DOMException("Permission denied", "NotAllowedError");
        if (f.gumReject === "NotFound") throw new DOMException("No device", "NotFoundError");
        if (f.gumReject === "NotReadable") throw new DOMException("Busy", "NotReadableError");
        if (VC.gumHoldOn) {       // 模拟授权弹窗还挂着：等探针放行（VC.gumRelease()）
          VC.gumHeld += 1;
          try { await new Promise((res) => VC.gumPending.push({ res })); } finally { VC.gumHeld -= 1; }
        }
        if (f.gumReal) { VC.gumCalls[VC.gumCalls.length - 1].usedFakeDevice = true; return origGum(constraints); }
        return fakeMicStream(typeof f.amplitude === "number" ? f.amplitude : 0.3);
      };
    }
  } catch (e) {}
})();
"""

REAL_STUB = r"""
(() => {
  const VC = (window.__VC__ = {
    acCreated: [], acClosed: [], srInstances: [], speakCalls: [], playCalls: [],
    flags: (() => { try { return JSON.parse(localStorage.getItem("__vc_flags") || "{}"); } catch (e) { return {}; } })(),
  });
  window.__VC_FLAGS__ = VC.flags;
  const RealAC = window.AudioContext || window.webkitAudioContext;
  if (RealAC && VC.flags.noAcWrap !== true) {
    window.AudioContext = class extends RealAC {
      constructor(...a) { super(...a); VC.acCreated.push(this); }
      close() { VC.acClosed.push(this); return super.close(); }
    };
  }
  VC.srInstances = []; VC.gumLive = 0; VC.asrCalls = []; VC.mic = { scripted: false, level: 0 };
  // 合成麦克风流（页面内的语音监听不再用浏览器识别接口；真实模式下不碰真实麦克风，用这个喂声音）
  const RealAC2 = window.AudioContext || window.webkitAudioContext;
  VC.fakeMic = async () => {
    VC.gumLive++;
    const ctx = new RealAC2();
    const dest = ctx.createMediaStreamDestination();
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    let phase = 0;
    proc.onaudioprocess = (e) => { const out = e.outputBuffer.getChannelData(0);
      for (let i = 0; i < out.length; i++) out[i] = Math.sin(phase++ / 12) * VC.mic.level; };
    proc.connect(dest);
    const sink = ctx.createGain(); sink.gain.value = 0; proc.connect(sink); sink.connect(ctx.destination);
    const stream = dest.stream;
    for (const tr of stream.getTracks()) { const os = tr.stop.bind(tr); tr.stop = () => { VC.gumLive = Math.max(0, VC.gumLive - 1); try { ctx.close(); } catch (e) {} os(); }; }
    return stream;
  };
  VC.say = async (ms, level = 0.3, tailMs = 1100) => { VC.mic.level = level; await new Promise((r) => setTimeout(r, ms)); VC.mic.level = 0; await new Promise((r) => setTimeout(r, tailMs)); };
  // fetch：默认原样放行；flags.stubAsr 打开时只拦识别接口（返回 flags.asrText），并记录调用
  const realFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    if (VC.flags.stubAsr && url.includes("/v1/tools/asr")) {
      const entry = { t: Date.now() }; VC.asrCalls.push(entry);
      try { const fd = init && init.body; if (fd && typeof fd.entries === "function") for (const [k, v] of fd.entries()) if (v instanceof File) entry.wavBytes = v.size; } catch (e) {}
      entry.reply = VC.flags.asrText != null ? VC.flags.asrText : "恢复之后听到的一句";
      await new Promise((r) => setTimeout(r, 200));
      return new Response(JSON.stringify({ text: entry.reply }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/v1/tools/tts")) VC.tts = (VC.tts || 0) + 1;     // 真实的合成调用，只计数
    return realFetch(input, init);
  };
  try {
    const s = window.speechSynthesis;
    if (s && !s.__vcWrapped) {
      const os = s.speak.bind(s);
      s.speak = function (u) { VC.speakCalls.push({ text: String(u && u.text || "").slice(0, 200), t: Date.now() }); return os(u); };
      s.__vcWrapped = true;
    }
  } catch (e) {}
  try {
    const op = HTMLMediaElement.prototype.play;
    if (!op.__vcWrapped) {
      HTMLMediaElement.prototype.play = function () { window.__VC__.playCalls.push({ t: Date.now(), src: (this.currentSrc || this.src || "").slice(-40) }); return op.call(this); };
      op.__vcWrapped = true;
    }
  } catch (e) {}
})();
"""

HELPERS = r"""
const VC = window.__VC__;
const mark = () => { window.__VC_MARK__ = VC.snap(); return window.__VC_MARK__; };
const snap = () => VC.snap();
const q = (s) => document.querySelector(s);
const qa = (s) => [...document.querySelectorAll(s)];
const openVoice = async () => {
  if (!q(".voice-panel")) {
    const orb = q('button[aria-label="打开语音助手"]');
    if (!orb) return false;
    orb.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (q(".voice-panel")) break; }
  }
  return !!q(".voice-panel");
};
const closeVoice = async () => { q(".voice-head-actions .voice-icon-btn:last-child")?.click(); await sleep(400); return !q(".voice-panel"); };
const toolBtn = (label) => qa(".voice-tools .voice-tool").find((b) => b.getAttribute("aria-label") === label);
// 页面内监听（DeepSeek 识别）相关：识别接口被调用的记录 / 往假麦克风里说一声 / 等到第 n 次识别
const asrCalls = () => VC.fetchCalls.filter((c) => (c.url || "").includes("/v1/tools/asr"));
const asrTexts = () => asrCalls().map((c) => c.reply);
const say = (ms, level = 0.3, tailMs = 1100) => VC.say(ms, level, tailMs);
// 切回连续单音（录音识别的用例要录到稳定的声音）；VC.quiet / VC.say 会把假麦克风留在按脚本发声的模式
const tone = () => { VC.mic.scripted = false; };
// 把开关写回存储：VC.flags 在页面加载时从 localStorage 读，只改内存里的话刷新后会丢
const saveFlags = () => { try { localStorage.setItem("__vc_flags", JSON.stringify(VC.flags)); } catch (e) {} };
const waitAsr = async (n, tries = 40) => { for (let i = 0; i < tries; i++) { if (asrCalls().length >= n) break; await sleep(150); } return asrCalls().length; };
// 观察点：把页面内监听器的 暂停/恢复/停止/启动 都记下来。
// 开发服务器热更新之后，页面里用的模块地址带时间戳（/src/voiceListener.ts?t=…）；按不带时间戳的地址导入
// 拿到的是另一个类，补丁打不到页面上（日志永远是空的，看着却不像出错）。所以取页面实际加载过的那个地址。
// VC.startLog 里有记录 = 观察点确实挂上了（V7 会断言这一点）
const spyListener = async () => {
  if (VC.pauseLog) return;
  VC.pauseLog = []; VC.startLog = [];
  const urls = performance.getEntriesByType("resource").map((e) => e.name).filter((n) => /\/src\/voiceListener\.ts(\?|$)/.test(n));
  VC.spyUrl = urls.length ? urls[urls.length - 1] : "/src/voiceListener.ts";
  const m = await import(VC.spyUrl);
  const proto = m.VoiceListener.prototype;
  const origPaused = proto.setPaused, origStop = proto.stop, origStart = proto.start;
  proto.setPaused = function (p) { VC.pauseLog.push({ t: Date.now(), p }); return origPaused.call(this, p); };
  proto.start = async function () { const id = VC.startLog.length + 1; VC.startLog.push({ t: Date.now(), id }); const r = await origStart.call(this); this.__probeId = id; VC.pauseLog.push({ t: Date.now(), started: id }); return r; };
  proto.stop = function () { VC.pauseLog.push({ t: Date.now(), stopped: this.__probeId ?? null }); return origStop.call(this); };
};
const pauseLogSince = (t0) => (VC.pauseLog || []).filter((e) => e.t >= t0).map((e) => e.started ? `启动#${e.started}` : e.stopped != null ? `停止#${e.stopped}` : (e.p ? "暂停" : "恢复"));
// 第 n 次识别送去的音频时长（秒）：WAV 44 字节头 + 16k 单声道 16 位
const asrSeconds = (n) => { const sz = asrCalls()[n]?.form?.file?.size; return typeof sz === "number" ? Math.round((sz - 44) / 32000 * 100) / 100 : null; };
// 实时对话相关：合成请求 / 流式聊天请求 / 非 HMR 的 WebSocket（网关移除后应为 0）/ 状态灯
const ttsCalls = () => VC.fetchCalls.filter((c) => (c.url || "").includes("/v1/tools/tts"));
const chatReqs = () => VC.chatReqs || [];
const voiceWs = () => VC.wsCreated.filter((w) => !w.hmr);
const dotCls = () => q(".voice-dot")?.className ?? "";
const dotIs = (s) => dotCls().includes(s);
const waitDot = async (cls, want = true, tries = 50) => { for (let i = 0; i < tries; i++) { if (dotIs(cls) === want) return true; await sleep(150); } return dotIs(cls) === want; };
const setMock = (fn) => { window.__SHEETPI__.agentMock = fn; };
const clearMock = () => { delete window.__SHEETPI__.agentMock; };
const tipsText = () => qa(".voice-tip").map((t) => t.textContent.trim()).join(" | ");
const lastReply = () => q(".voice-last")?.textContent?.trim() || "";
const mockReply = (text = "好的，已完成。") => async () => ({ choices: [{ message: { role: "assistant", content: text } }] });
const sendViaInput = async (text) => {
  const inp = q(".voice-input-row input");
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(inp, text); inp.dispatchEvent(new Event("input", { bubbles: true }));
  inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await sleep(300);
};
const dangerMockFactory = () => {
  let round = 0;
  return async () => {
    round++;
    if (round % 2 === 1) return { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "t" + round, type: "function",
      function: { name: "task", arguments: JSON.stringify({ task: "delete-sheet", params: { name: "探针临时表-不存在" } }) } }] } }] };
    return { choices: [{ message: { role: "assistant", content: "本轮结束" } }] };
  };
};
"""


# ---------------------------------------------------------------------------
# 启动器
# ---------------------------------------------------------------------------
def launch_muted(prefix):
    extra = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
             "--autoplay-policy=no-user-gesture-required"]
    return harness.launch_chrome(prefix=prefix, extra_args=extra)


def launch_real(prefix):
    """真实链路（V13/V14）：无 --mute-audio、无 autoplay 限制；仍带假麦克风参数。不改 harness.py。"""
    sock = socket.socket(); sock.bind(("127.0.0.1", 0)); port = sock.getsockname()[1]; sock.close()
    profile = tempfile.mkdtemp(prefix=f"sheetpi-{prefix}-")
    chrome = subprocess.Popen([
        CHROME, "--headless=new", "--no-sandbox", "--disable-gpu",
        "--window-size=1440,900",
        f"--remote-debugging-port={port}", "--no-first-run", f"--user-data-dir={profile}", "about:blank",
        "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    info = harness.wait_debug_port(port, chrome)
    from websocket import create_connection

    class Sess:
        def __init__(self2):
            self2.ws = create_connection(
                next(t["webSocketDebuggerUrl"] for t in info if t["type"] == "page"), timeout=harness.WS_TIMEOUT)
            self2.mid = 0
        def send(self2, method, params=None):
            self2.mid += 1
            self2.ws.send(json.dumps({"id": self2.mid, "method": method, "params": params or {}}))
            while True:
                msg = json.loads(self2.ws.recv())
                if msg.get("id") == self2.mid:
                    if "error" in msg:
                        raise RuntimeError(f"{method}: {msg['error']}")
                    return msg["result"]
        def ev(self2, expr):
            r = self2.send("Runtime.evaluate", {"expression": expr, "awaitPromise": True, "returnByValue": True})
            if r.get("exceptionDetails"):
                raise RuntimeError(json.dumps(r["exceptionDetails"], ensure_ascii=False)[:1500])
            return r["result"].get("value")
        def shot(self2, path):
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).write_bytes(base64.b64decode(self2.send("Page.captureScreenshot", {"format": "png"})["data"]))

    try:
        sess = Sess()
    except Exception:
        chrome.terminate(); shutil.rmtree(profile, ignore_errors=True); raise
    sess._chrome, sess._profile = chrome, profile
    return chrome, sess


def open_app(sess, stub_source, muted=True, url=URL):
    sess.send("Page.enable")
    if muted:
        sess.send("Page.addScriptToEvaluateOnNewDocument", {"source": harness.AUDIO_STUB})
    if stub_source:
        sess.send("Page.addScriptToEvaluateOnNewDocument", {"source": stub_source})
    sess.send("Page.navigate", {"url": url})
    return wait_ready(sess)


def wait_ready(sess, timeout=45):
    ready_expr = harness._ready("true")
    deadline = time.time() + timeout
    while time.time() < deadline:
        time.sleep(0.5)
        try:
            if sess.ev(ready_expr):
                time.sleep(1.5)
                return True
        except Exception:
            pass
    return False


def reload_and_wait(send, ev, timeout=45):
    """send/ev 是 Session 的绑定方法（两参探针签名）。"""
    send("Page.reload", {"ignoreCache": False})
    deadline = time.time() + timeout
    while time.time() < deadline:
        time.sleep(0.5)
        try:
            if ev(harness._ready("true")):
                time.sleep(1.5)
                return True
        except Exception:
            pass
    return False


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("-")]
    only = [x for x in os.environ.get("PROBE_ONLY", "").split(",") if x] or args
    if REAL and not only:
        only = ["V13_real_playback", "V14_realtime_loop", "V15_auto_real_asr", "V16_wake_real_asr", "V17_mic_real_asr", "V19_realtime_two_phrases"]   # 真实模式默认只跑真实链路探针
    if not REAL and not only:
        only = [n for n in PROBES if not n.startswith(("V13", "V14", "V15", "V16", "V17", "V19"))]   # 静音模式不碰真实链路
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    chrome, sess = (launch_muted("voice-probe") if not REAL else launch_real("voice-real"))
    results = {}
    try:
        if not open_app(sess, REAL_STUB if REAL else VOICE_STUB, muted=not REAL):
            print(f"页面未就绪：确认 dev server 在运行（{URL}）")
            sys.exit(2)
        for name, fn in PROBES.items():
            if only and name not in only:
                continue
            t0 = time.time()
            try:
                if len(inspect.signature(fn).parameters) == 2:
                    out = fn(sess.send, sess.ev)
                else:
                    out = sess.ev(vjs(fn()))
                results[name] = out
                print(f"### {name} ({time.time() - t0:.1f}s)\n{json.dumps(out, ensure_ascii=False, indent=1)}\n", flush=True)
            except Exception as e:
                results[name] = {"PROBE_ERROR": str(e)[:600]}
                print(f"### {name} PROBE_ERROR: {str(e)[:600]}\n", flush=True)
    finally:
        try:
            sess.close()
        except Exception:
            pass
        try:
            chrome.terminate(); chrome.wait(10)
        except Exception:
            pass
        shutil.rmtree(getattr(sess, "_profile", ""), ignore_errors=True)
        suffix = ".real.json" if REAL else ".json"
        (RESULTS_DIR / f"results{suffix}").write_text(json.dumps(results, ensure_ascii=False, indent=1))
        print(f"结果已保存：{RESULTS_DIR / f'results{suffix}'}")
        bad, total = failed_flags(results)
        print(f"\n===== {'真实链路' if REAL else '静音套件'}：{total} 项断言通过，{len(bad)} 项失败 =====")
        for b in bad:
            print("  ✗", b)
        sys.exit(1 if bad else 0)


# ---------------------------------------------------------------------------
# 探针（静音模式 14 个 + 真实模式 2 个）
# ---------------------------------------------------------------------------

@probe("V10_e2e8")
def _():
    """V10：e2e.py 里从未执行过的 9 个语音用例（15.7d21/d23/d25/d26/d27/d28/d29/d30/d33），
    断言搬进静音探针。在种 Key 之前跑（d23/d30 需要“无 Key”状态）。"""
    return r"""
    const out = {};
    out.ready = typeof S === "object" && !!S.api && !localStorage.getItem("sheetpi.agent.key.v1");
    setMock(() => ({ choices: [{ message: { role: "assistant", content: "语音回复" } }] }));
    const closeAll = async () => {
      if (q(".voice-panel")) await closeVoice();
      if (q(".agent-sidebar")) { q('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click(); await sleep(250); }
    };
    await closeAll();
    // d21 语音助手面板（与侧栏互斥）
    {
      await openVoice();
      out.d21_panel = !!q(".voice-panel");
      out.d21_noSidebar = !q(".agent-sidebar");
      q(".voice-head-actions .voice-icon-btn")?.click(); await sleep(450);
      out.d21_sidebarAfter = !!q(".agent-sidebar");
      out.d21_noPanelAfter = !q(".voice-panel");
      await closeAll();
    }
    // d23 语音常驻监听 + 需要操作提示（无 Key → tips 有“未连接”）
    {
      await openVoice();
      const labels = qa(".voice-tools .voice-tool").map((b) => b.getAttribute("aria-label")).join(" ");
      out.d23_wake = labels.includes("唤醒监听");
      await sleep(600);
      out.d23_need = !!tipsText();
      out.d23_tipsHead = tipsText().slice(0, 90);
      await closeAll();
    }
    // d25 语音/侧栏切换按钮 + orb 互斥
    {
      q('button[aria-label="打开智能侧边栏"]')?.click(); await sleep(500);
      out.d25_sidebar = !!q(".agent-sidebar");
      out.d25_noOrb = !q(".siri-orb");
      out.d25_voiceBtn = !!q('button[aria-label="切换到语音助手"]');
      q('button[aria-label="切换到语音助手"]')?.click(); await sleep(500);
      out.d25_panel = !!q(".voice-panel");
      out.d25_noSidebarAfter = !q(".agent-sidebar");
      await closeAll();
      out.d25_orbAfter = !!q(".siri-orb");
    }
    // d26 语音：自动对话/唤醒词/声音设置
    {
      await openVoice();
      const labels = qa(".voice-tools .voice-tool").map((b) => b.getAttribute("aria-label"));
      out.d26_auto = labels.includes("自动对话");
      out.d26_wake = labels.includes("唤醒监听");
      await closeAll();
      q('button[title="设置"]')?.click(); await sleep(450);
      qa(".settings-tab").find((b) => b.textContent.trim() === "智能")?.click(); await sleep(550);
      const prefLabels = qa(".ai-settings .pref-label").map((x) => x.textContent);
      out.d26_voiceSettings = prefLabels.includes("语音声音") && prefLabels.some((x) => x.includes("语速"))
        && prefLabels.includes("语音唤醒词") && prefLabels.includes("语音识别敏感度");
      q(".settings-close")?.click(); await sleep(350);
    }
    // d27 语音模式系统提示（口语化）
    {
      let cap = null;
      setMock((o) => { cap = o.messages; return { choices: [{ message: { role: "assistant", content: "好" } }] }; });
      await openVoice();
      await sendViaInput("你好");
      for (let i = 0; i < 30 && !cap; i++) await sleep(100);
      const sys = String((cap || [])[0]?.content ?? "");
      out.d27_voiceHint = sys.includes("[语音模式]");
      await closeAll();
      setMock(() => ({ choices: [{ message: { role: "assistant", content: "语音回复" } }] }));
    }
    // d28 录音识别按钮 / d29 实时对话入口
    {
      await openVoice();
      const labels = qa(".voice-tools .voice-tool").map((b) => b.getAttribute("aria-label"));
      out.d28_record = labels.includes("录音识别");
      out.d29_realtime = labels.includes("实时对话");
      // d30 录音识别无 Key 提示
      toolBtn("录音识别")?.click();
      await sleep(900);
      const need = tipsText();
      out.d30_needKey = /API Key|未连接/.test(need);
      out.d30_tip = need.slice(0, 120);
      await closeAll();
    }
    // d33 语音序号选择 ask 选项（busy 时也要处理）
    {
      let n = 0;
      setMock(async () => {
        n++;
        if (n === 1) return { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "a2", type: "function", function: { name: "ask_user", arguments: JSON.stringify({ question: "选哪个表？", options: ["工作表1", "Sheet1"] }) } }] } }] };
        return { choices: [{ message: { role: "assistant", content: "已选择" } }] };
      });
      q('button[aria-label="打开智能侧边栏"]')?.click(); await sleep(500);
      const ta = q(".agent-inputbox textarea");
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
      setter.call(ta, "选一个表"); ta.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(150);
      q(".agent-composer .agent-btn.primary")?.click();
      for (let i = 0; i < 30; i++) { if (q(".agent-ask-options button")) break; await sleep(100); }
      out.d33_hadPanel = !!q(".agent-ask-options button");
      setter.call(ta, "1"); ta.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(150);
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await sleep(900);
      out.d33_resolved = !q(".agent-ask-options button");
      await closeAll();
    }
    clearMock();
    const all = ["d21_panel", "d21_noSidebar", "d21_sidebarAfter", "d21_noPanelAfter", "d23_wake", "d23_need",
      "d25_sidebar", "d25_noOrb", "d25_voiceBtn", "d25_panel", "d25_noSidebarAfter", "d25_orbAfter",
      "d26_auto", "d26_wake", "d26_voiceSettings", "d27_voiceHint", "d28_record", "d29_realtime", "d30_needKey",
      "d33_hadPanel", "d33_resolved"];
    out.summary = all.map((k) => ({ k, pass: out[k] === true }));
    out.allPass = all.every((k) => out[k] === true);
    return out;
    """


@probe("S1_plant_key")
def _(send, ev):
    """种入假 API Key（keystore 同款 AES-GCM 逻辑）+ 语音偏好（tide/1.2/0.8/呱呱/standard），刷新生效。"""
    ev(vjs(r"""
      localStorage.setItem("sheetpi.ai.prefs.v1", JSON.stringify({
        enabled: true, model: "deepseek-flash", permissionMode: "auto", rememberKey: false, nickname: "探针",
        replyStyle: "concise", language: "auto", showToolCalls: true, contextScope: "selection",
        allowWholeSheet: false, keepHistory: false, autoCompact: false, compactPercent: 65, summaryMaxChars: 3000,
        wakeWord: "呱呱", voiceName: "", voiceRate: 1.2, voicePitch: 0.8, ttsVoice: "tide",
        voiceSensitivity: "standard", maxToolRounds: 30, compactKeep: 10, customInstructions: "", __v: 5
      }));
      const db = await new Promise((res, rej) => { const r = indexedDB.open("sheetpi-secrets", 1);
        r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains("crypto")) r.result.createObjectStore("crypto"); };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      let ck = await new Promise((res, rej) => { const tx = db.transaction("crypto", "readonly");
        const rq = tx.objectStore("crypto").get("agent-key");
        rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); tx.oncomplete = () => db.close(); });
      if (!ck) {
        ck = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        const db2 = await new Promise((res, rej) => { const r = indexedDB.open("sheetpi-secrets", 1);
          r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        await new Promise((res, rej) => { const tx = db2.transaction("crypto", "readwrite");
          tx.objectStore("crypto").put(ck, "agent-key"); tx.oncomplete = () => { db2.close(); res(); }; tx.onerror = () => rej(tx.error); });
      }
      const b64 = (bytes) => { let s = ""; bytes.forEach((b) => { s += String.fromCharCode(b); }); return btoa(s); };
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const buf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, ck, new TextEncoder().encode("sk-voice-probe-fake-000000000000"));
      localStorage.setItem("sheetpi.agent.key.v1", JSON.stringify({ v: 1, iv: b64(iv), data: b64(new Uint8Array(buf)), savedAt: Date.now() }));
      return true;
    """))
    reload_and_wait(send, ev)
    return ev(vjs(r"""
      q('button[aria-label="打开智能侧边栏"]')?.click(); await sleep(400);
      const emptyConnect = !!q(".agent-empty-connect");
      q('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click(); await sleep(300);
      return { keyPlanted: !!localStorage.getItem("sheetpi.agent.key.v1"), emptyConnectGone: !emptyConnect };
    """))


@probe("V1_panel_enter_exit")
def _():
    """V1（审计 5.2 相关）：进/出语音面板。进入不占麦克风（自动对话默认关、实时不开）；
    实时对话不再有网关连接，开 / 关只是一路页面内监听的起停；自动与实时互斥；
    关闭面板后监听停、AudioContext 关、轨道停。"""
    return r"""
    const out = {};
    mark();
    VC.flags.amplitude = 0.3;
    if (q(".voice-panel")) await closeVoice();
    const m0 = mark();
    out.opened = await openVoice();
    await sleep(1700);   // 等进入播报（beep+TTS）
    out.ui = {
      dot: !!q(".voice-dot"), title: q(".voice-title")?.textContent?.trim(),
      tools: qa(".voice-tools .voice-tool").map((b) => b.getAttribute("aria-label")),
      micBtn: !!q(".voice-mic"), hint: q(".voice-hint")?.textContent?.slice(0, 60),
      statusText: q(".voice-status span:nth-child(2)")?.textContent?.trim(),
    };
    out.onEnter = { srCreated: snap().sr - m0.sr, gumCalled: snap().gum - m0.gum,
      // 进入面板时「自动」默认关（与本探针头部注释一致；2026-11-30 前这个字段叫 autoBtnOn，
      // 期望值写反了：断言“开着”但实际一直验证的是默认关，历次结果里都是 false）
      autoBtnOff: toolBtn("自动对话")?.classList.contains("on") === false,
      noBrowserRecognition: VC.srInstances.length === 0 };
    // 打开实时对话（2026-11-30 起不再有网关：不建任何连接，只是一路页面内监听）
    VC.quiet();
    const ws0 = VC.wsCreated.length;
    toolBtn("实时对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (toolBtn("实时对话")?.classList.contains("on")) break; }
    out.realtimeOn = toolBtn("实时对话")?.classList.contains("on") ?? false;
    await sleep(900);
    out.realtime = { oneMic: VC.gumLive === 1, noNewWs: VC.wsCreated.length === ws0, noVoiceWs: voiceWs().length === 0 };
    // 再点一下 = 关闭：麦克风放掉
    const tr0 = VC.tracksStopped;
    toolBtn("实时对话")?.click(); await sleep(600);
    out.realtimeOff = { off: !(toolBtn("实时对话")?.classList.contains("on") ?? true),
      micReleased: VC.gumLive === 0, tracksEnded: VC.tracksStopped > tr0 };
    // 再开一次实时，然后打开自动对话（互斥，同一时刻只有一路监听），再关闭面板 → unmount 清理
    VC.quiet();
    toolBtn("实时对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (toolBtn("实时对话")?.classList.contains("on")) break; }
    const gum1 = VC.gumCalls.length;
    toolBtn("自动对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(150); if (toolBtn("自动对话")?.classList.contains("on") && VC.gumLive >= 1) break; }
    await sleep(700);
    out.autoTakesOver = { autoOn: toolBtn("自动对话")?.classList.contains("on") ?? false,
      oneStream: VC.gumLive === 1, newGumCalls: VC.gumCalls.length - gum1,
      // 实时被自动取代后按钮要复位（2026-11-30 修复前这里只会亮着不灭，只是观察值不作断言）
      realtimeBtnReset: (toolBtn("实时对话")?.classList.contains("on") ?? true) === false };
    const srCount = snap().sr;
    const acFrom = VC.acCreated.length;
    out.closed = await closeVoice();
    await sleep(700);
    out.afterClose = {
      panelGone: !q(".voice-panel"), orbBack: !!q(".siri-orb"),
      srStopped: VC.srInstances.slice(srCount).every((r) => r.stopCount >= 1 || r.abortCount >= 1),
      allMicReleased: VC.gumLive === 0,
      acClosed: VC.acCreated.slice(acFrom).every((c) => c.__vc && VC.acClosed.includes(c.__vc.id)),
      tracksEnded: VC.tracksStopped >= 1,
    };
    return out;
    """


@probe("V2_conditions")
def _():
    """V2：非安全上下文 / 无 getUserMedia / 权限被拒 / 无设备 下的「录音识别」「检测麦克风」提示。
    （无 Key 的提示在 V10 的 d30 已验。）"""
    return r"""
    const out = {};
    await openVoice();
    await sleep(1500);
    // (a) 非安全上下文
    Object.defineProperty(window, "isSecureContext", { get: () => false, configurable: true });
    toolBtn("检测麦克风")?.click(); await sleep(600);
    out.insecure = { tip: tipsText().slice(0, 150), ok: tipsText().includes("非安全上下文") };
    Object.defineProperty(window, "isSecureContext", { get: () => true, configurable: true });
    // (b) 浏览器不支持 getUserMedia
    const realMD = Object.getOwnPropertyDescriptor(Navigator.prototype, "mediaDevices")?.get?.call(navigator) ?? navigator.mediaDevices;
    Object.defineProperty(navigator, "mediaDevices", { get: () => undefined, configurable: true });
    toolBtn("检测麦克风")?.click(); await sleep(600);
    out.noGUM_detect = { tip: tipsText().slice(0, 170), ok: tipsText().includes("不支持麦克风") };
    toolBtn("录音识别")?.click(); await sleep(800);
    const recTip = tipsText();
    out.noGUM_record = { tip: recTip.slice(0, 200),
      friendly: recTip.includes("不支持麦克风 API") || /Chrome|Edge/.test(recTip),
      nonEmpty: !!recTip, notStuck: !toolBtn("录音识别")?.disabled };
    Object.defineProperty(navigator, "mediaDevices", { get: () => realMD, configurable: true });
    // (c) 权限被拒
    VC.flags.gumReject = "NotAllowed";
    toolBtn("录音识别")?.click(); await sleep(1000);
    out.denied = { tip: tipsText().slice(0, 190), ok: tipsText().includes("权限被拒绝") };
    VC.flags.gumReject = "";
    // (d) 设备不存在
    VC.flags.gumReject = "NotFound";
    toolBtn("录音识别")?.click(); await sleep(1000);
    out.noDevice = { tip: tipsText().slice(0, 190), ok: tipsText().includes("未检测到麦克风") };
    VC.flags.gumReject = "";
    // (e) 正常检测
    toolBtn("检测麦克风")?.click(); await sleep(700);
    out.detectOk = { tip: tipsText().slice(0, 150), ok: tipsText().includes("安全上下文") };
    await closeVoice();
    return out;
    """


@probe("V3_record_flow")
def _():
    """V3：录音识别全链路（假流 + ASR 假数据）；录音图零增益、不直连扬声器；“声音太小”路径。
    （120 秒上限在 V3b 用真实等待验证。）"""
    return r"""
    const out = {};
    mark(); tone();
    VC.flags.amplitude = 0.3; VC.flags.asrText = "给表头换个样式";
    setMock(mockReply("好的，已执行。"));
    await openVoice();
    await sleep(1800);   // 等进入播报结束
    toolBtn("录音识别")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (toolBtn("录音识别")?.classList.contains("on")) break; }
    out.recordingOn = toolBtn("录音识别")?.classList.contains("on") ?? false;
    out.gumConstraints = VC.gumCalls[VC.gumCalls.length - 1]?.constraints ?? null;
    await sleep(800);
    const graphs = VC.acCreated.map((c) => c.__vc).filter((v) => v.conns.some((c) => c.src === "MediaStreamAudioSourceNode"));
    const graph = graphs.length ? graphs[graphs.length - 1].conns : [];
    out._graph = graph;      // 原始连接记录（下划线开头：不计断言；里面的 toDestination 是数据不是断言）
    out.gainZeroSink = graph.some((c) => c.src === "ScriptProcessorNode" && c.dest === "GainNode" && c.gain === 0);
    out.sinkToDestination = graph.some((c) => c.src === "GainNode" && c.toDestination);
    out.noDirectSpeaker = !graph.some((c) => c.src === "ScriptProcessorNode" && c.toDestination);
    toolBtn("录音识别")?.click();
    for (let i = 0; i < 35; i++) { await sleep(200); if (snap().asr > 0) break; }
    out.asrCalled = snap().asr > 0;
    const asrEntry = VC.fetchCalls.filter((c) => (c.url || "").includes("/v1/tools/asr")).pop() ?? null;
    out.asrForm = asrEntry?.form ?? null;
    await sleep(900);
    out.lastReply = lastReply().slice(0, 40);
    out.sentToAssistant = out.lastReply.includes("好的，已执行");
    // “声音太小”（0.001 < standard 阈值 0.05）
    const asrBefore = snap().asr;
    VC.flags.amplitude = 0.001;
    toolBtn("录音识别")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (toolBtn("录音识别")?.classList.contains("on")) break; }
    await sleep(800);
    toolBtn("录音识别")?.click();
    await sleep(1000);
    out.tooQuiet = { tip: tipsText().slice(0, 170), ok: tipsText().includes("声音太小"), asrNotCalled: snap().asr === asrBefore };
    clearMock();
    await closeVoice();
    return out;
    """


@probe("V3b_record_cap_120s")
def _():
    """V3/审计 5.6：120 秒上限。真实等待 ~121 秒，验证到点自动停止并识别（不注桩）。"""
    return r"""
    const out = {};
    mark(); tone();
    VC.flags.amplitude = 0.3; VC.flags.asrText = "超时前的最后一句话";
    setMock(mockReply("收到。"));
    await openVoice();
    await sleep(1800);
    const t0 = Date.now();
    toolBtn("录音识别")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (toolBtn("录音识别")?.classList.contains("on")) break; }
    out.started = toolBtn("录音识别")?.classList.contains("on") ?? false;
    let autoStopped = false;
    for (let i = 0; i < 280; i++) {
      await sleep(500);
      if (!(toolBtn("录音识别")?.classList.contains("on") ?? false)) { autoStopped = true; break; }
    }
    out.autoStopped = autoStopped;
    out.elapsedS = Math.round((Date.now() - t0) / 100) / 10;
    out.tipAfterCap = tipsText().slice(0, 120);
    out.capTipOk = tipsText().includes("120 秒上限");
    out.asrCalledAfterCap = snap().asr > 0;
    clearMock();
    await closeVoice();
    return out;
    """


@probe("V4_beep_ctx")
def _():
    """V4（审计 5.2）：提示音复用同一个 AudioContext；面板关闭时关闭。"""
    return r"""
    const out = {};
    mark();
    setMock(mockReply("第一条回复完毕。"));
    const ac0 = VC.acCreated.length;          // 在开面板前快照：本探针内创建的 AudioContext 全部计入
    await openVoice();
    await sleep(1900);   // 进入播报：beep("done") ×1
    const beepCtxs = () => VC.acCreated.slice(ac0).filter((c) => c.__vc.oscs > 0);
    const ttsBase = VC.fetchCalls.filter((c) => (c.url || "").includes("/v1/tools/tts")).length;
    out.afterEntry = { beepCtxCount: beepCtxs().length, oscs: beepCtxs().map((c) => c.__vc.oscs) };
    await sendViaInput("测试提示音");
    for (let i = 0; i < 50; i++) { await sleep(250); if (lastReply().includes("第一条回复")) break; }
    await sleep(700);
    out.afterReply = { beepCtxCount: beepCtxs().length, oscs: beepCtxs().map((c) => c.__vc.oscs),
      replyTtsFired: VC.fetchCalls.filter((c) => (c.url || "").includes("/v1/tools/tts")).length > ttsBase };
    out.reusedSameCtx = beepCtxs().length === 1 && (beepCtxs()[0]?.__vc.oscs ?? 0) >= 2;
    const id = beepCtxs()[0]?.__vc.id;
    await closeVoice();
    await sleep(800);
    out.closedOnExit = id != null && VC.acClosed.includes(id);
    await openVoice();
    await sleep(1900);
    const again = VC.acCreated.slice(ac0).filter((c) => c.__vc.oscs > 0);
    out.reopenNewCtx = again.length >= 2 && again[again.length - 1].__vc.id !== id;
    clearMock();
    await closeVoice();
    return out;
    """


@probe("V5_voice_confirm")
def _():
    """V5（审计 5.1）：语音确认。有待确认的操作时，用麦克风按钮说出 6 句话核对判定；unclear 挂起；
    确认/取消是否真的执行从侧栏消息流核对。语音走页面内监听 + DeepSeek 识别（桩）。"""
    return r"""
    const out = {};
    mark(); VC.quiet(); VC.asrQueue.length = 0;
    await openVoice();
    await sleep(1800);
    const words = ["确定", "不确定", "不可以", "好像不对", "再想想，不好说", "可以"];
    setMock(dangerMockFactory());
    const verdicts = [];
    for (const word of words) {
      await sendViaInput("帮我删除工作表");
      for (let i = 0; i < 45; i++) { await sleep(200); if (q(".voice-confirm")) break; }
      const pendingShown = !!q(".voice-confirm");
      const a0 = asrCalls().length;
      q(".voice-mic")?.click();
      for (let i = 0; i < 25; i++) { await sleep(100); if (q(".voice-mic")?.classList.contains("on")) break; }
      VC.asrQueue.push(word);
      await say(900);
      for (let i = 0; i < 45; i++) { await sleep(150); if (asrCalls().length > a0 && !q(".voice-confirm")) break; }
      const cleared = !q(".voice-confirm");
      for (let i = 0; i < 45; i++) { await sleep(200); if (!q(".voice-confirm") && lastReply().includes("本轮结束")) break; }
      await sleep(300);
      verdicts.push({ word, pendingShown, cleared, heard: asrTexts()[a0] ?? null,
        micOffAfter: !(q(".voice-mic")?.classList.contains("on") ?? true) });
    }
    out.verdicts = verdicts;
    out.allHeard = verdicts.every((v) => v.heard === v.word);                 // 六句话都经过识别接口送到
    out.allHandled = verdicts.every((v) => v.pendingShown && v.cleared && v.micOffAfter);
    // unclear：挂起时应保持等待，不当新指令发送
    await sendViaInput("再删一次");
    for (let i = 0; i < 45; i++) { await sleep(200); if (q(".voice-confirm")) break; }
    const a1 = asrCalls().length;
    q(".voice-mic")?.click();
    for (let i = 0; i < 25; i++) { await sleep(100); if (q(".voice-mic")?.classList.contains("on")) break; }
    VC.asrQueue.push("今天中午吃什么");
    await say(900);
    for (let i = 0; i < 45; i++) { await sleep(150); if (asrCalls().length > a1) break; }
    await sleep(900);
    out.unclearHeard = asrTexts()[a1] === "今天中午吃什么";
    out.unclearStaysPending = !!q(".voice-confirm");
    q(".voice-confirm button:nth-child(2)")?.click(); await sleep(700);
    out.cancelBtnWorks = !q(".voice-confirm");
    // 切侧栏核对：语音“确定”的轮次真的执行了任务（工具消息有结果），取消的轮次显示“已取消”
    q(".voice-head-actions .voice-icon-btn")?.click(); await sleep(550);
    const toolMsgs = qa(".agent-msg.tool").map((t) => ({
      name: t.querySelector(".agent-tool-name")?.textContent?.trim() ?? "",
      detail: (t.querySelector(".agent-text")?.textContent ?? "").slice(0, 90),
    }));
    out.toolMsgCount = toolMsgs.length;
    out.evidence = { executed: toolMsgs.filter((t) => t.name === "task" && !t.detail.includes("已取消")).length,
      cancelled: toolMsgs.filter((t) => t.detail.includes("已取消")).length };
    out.ranAfterVoiceConfirm = out.evidence.executed >= 2;   // 「确定」「可以」两轮真的执行了任务
    out.cancelledByVoice = out.evidence.cancelled >= 4;      // 不确定/不可以/好像不对/再想想（+按钮取消的一轮）
    out.noBrowserRecognition = VC.srInstances.length === 0;  // 全程没有调用浏览器自带的识别接口
    clearMock();
    q('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click(); await sleep(350);
    return out;
    """


@probe("V6_wake_word")
def _(send, ev):
    """V6：唤醒监听（页面内监听 + DeepSeek 识别，桩）。
    不含唤醒词的句子不发送；默认唤醒词触发、只发后面的内容；识别把唤醒词写错（同音字、叠字变一个字、
    多出语气词）也能对上——同音写法由模型在启动唤醒监听时列一次并存进偏好；识别接口出错时提示但监听不中断；
    处理完一句自动继续听，麦克风流不重建；关掉释放麦克风；改词后新词生效、旧词失效。"""
    out = {}
    out["part1"] = ev(vjs(r"""
      const out = {};
      mark(); VC.quiet(); VC.asrQueue.length = 0;
      await spyListener();
      const T0 = Date.now(); VC.sayLog.length = 0; (VC.pauseLog || []).length = 0;
      const g0 = VC.gumCalls.length;
      let sends = 0;
      setMock(async () => { sends++; VC.pauseLog.push({ t: Date.now(), mockCall: sends }); return { choices: [{ message: { role: "assistant", content: "已收到唤醒指令。" } }] }; });
      // 应用启动唤醒监听时会让模型列一次“唤醒词可能被识别成哪些写法”，这里让小请求的桩返回一个数组
      VC.flags.chatJson = ["卦卦", "瓜瓜", "刮刮", "挂挂", "卦"];
      const storedVariants = () => { try { return JSON.parse(localStorage.getItem("sheetpi.ai.prefs.v1") || "{}").wakeVariants ?? null; } catch (e) { return null; } };
      const idle = async () => {
        for (let i = 0; i < 45; i++) { const d = q(".voice-dot"); if (d && !d.classList.contains("working") && !d.classList.contains("speaking")) break; await sleep(200); }
        await sleep(1000);     // 播报结束后的恢复有 350ms 延时
      };
      // 说一句（识别桩返回 text），等到它被送去识别；返回是否因此发送了消息
      const utter = async (text, ms = 1300) => {
        const k = asrCalls().length, s0 = sends;
        VC.asrQueue.push(text);
        await say(ms); await waitAsr(k + 1);
        for (let i = 0; i < 40; i++) { if (sends > s0) break; await sleep(200); }
        await idle();
        return { heard: asrTexts()[k] === text, sent: sends > s0 };
      };
      await openVoice();
      await sleep(1700);
      toolBtn("唤醒监听")?.click();
      for (let i = 0; i < 25; i++) { await sleep(150); if (VC.gumLive > 0) break; }
      out.wakeOn = toolBtn("唤醒监听")?.classList.contains("on") ?? false;
      out.micOpened = VC.gumLive === 1 && VC.gumCalls.length - g0 === 1;
      out.noBrowserRecognition = VC.srInstances.length === 0;
      // 同音写法：模型列出来 → 应用存进偏好
      for (let i = 0; i < 30; i++) { if (storedVariants()?.list?.includes("卦")) break; await sleep(200); }
      await sleep(400);
      const w = storedVariants();
      out.variantsSaved = !!w && w.word === "呱呱" && w.list.includes("卦") && !w.list.includes("呱呱");
      out._variants = w?.list ?? null;
      // 每个用例的原始结果放 _cases（下划线开头不计断言——sent=false 本来就是 noWake / onlyWakeWord 的预期），
      // 断言在下面单独列
      out._cases = {};
      out._cases.noWake = await utter("今天天气不错适合出去走走");
      out._cases.standard = await utter("呱呱，帮我冻结表头");
      // 识别把唤醒词写错的三种情况（真实识别实测遇到过）
      out._cases.homophoneCollapsed = await utter("卦描述统计当前表");
      out._cases.collapsed = await utter("呱描述统计当前表");
      out._cases.particle = await utter("呱呱啊！描述统计当前表");
      out._cases.homophone = await utter("瓜瓜，帮我冻结表头");
      out._cases.onlyWakeWord = await utter("呱呱");
      out.filtering = {
        noWakeNotSent: out._cases.noWake.heard === true && out._cases.noWake.sent === false,
        standardSent: out._cases.standard.heard === true && out._cases.standard.sent === true,
        homophoneCollapsedSent: out._cases.homophoneCollapsed.heard === true && out._cases.homophoneCollapsed.sent === true,
        collapsedSent: out._cases.collapsed.heard === true && out._cases.collapsed.sent === true,
        particleSent: out._cases.particle.heard === true && out._cases.particle.sent === true,
        homophoneSent: out._cases.homophone.heard === true && out._cases.homophone.sent === true,
        onlyWakeWordNotSent: out._cases.onlyWakeWord.heard === true && out._cases.onlyWakeWord.sent === false,
      };
      out.continuesListening = { asrTotal: asrCalls().length, stillOneStream: VC.gumLive === 1 && VC.gumCalls.length - g0 === 1 };
      out.timeline = [
        ...(VC.pauseLog || []).map((e) => ({ t: e.t - T0, ev: e.mockCall ? `模型被调用#${e.mockCall}` : e.started ? `启动#${e.started}` : e.stopped != null ? `停止#${e.stopped}` : (e.p ? "暂停" : "恢复") })),
        ...VC.sayLog.map((e) => ({ t: e.t - T0, ev: `说话${e.ms}ms` })),
        ...asrCalls().map((c, i) => ({ t: c.t - T0, ev: `识别#${i}:${c.reply}` })),
      ].sort((a, b) => a.t - b.t);
      // 识别接口出错：给出提示，监听不中断
      const a0 = asrCalls().length;
      VC.flags.asrFail = true;
      await say(900); await waitAsr(a0 + 1); await sleep(700);
      out.asrFail = { tipOk: tipsText().includes("识别失败"), tip: tipsText().slice(0, 90),
        stillOn: toolBtn("唤醒监听")?.classList.contains("on") ?? false, micStillOpen: VC.gumLive === 1 };
      VC.flags.asrFail = "";
      await sleep(1500);
      // 关掉唤醒监听 → 释放麦克风
      toolBtn("唤醒监听")?.click(); await sleep(600);
      out.wakeOff = { off: !(toolBtn("唤醒监听")?.classList.contains("on") ?? true), micReleased: VC.gumLive === 0 };
      await closeVoice();
      clearMock();
      // 改唤醒词 → 刷新
      const prefs = JSON.parse(localStorage.getItem("sheetpi.ai.prefs.v1") || "{}");
      prefs.wakeWord = "哇哇";
      localStorage.setItem("sheetpi.ai.prefs.v1", JSON.stringify(prefs));
      VC.flags.chatJson = ["娃娃", "蛙蛙"]; saveFlags();
      return out;
    """))
    reload_and_wait(send, ev)
    out["part2"] = ev(vjs(r"""
      const out = {};
      await sleep(700);
      VC.quiet(); VC.asrQueue.length = 0;
      let sends = 0;
      setMock(async () => { sends++; return { choices: [{ message: { role: "assistant", content: "新唤醒词生效。" } }] }; });
      const storedVariants = () => { try { return JSON.parse(localStorage.getItem("sheetpi.ai.prefs.v1") || "{}").wakeVariants ?? null; } catch (e) { return null; } };
      const idle = async () => {
        for (let i = 0; i < 45; i++) { const d = q(".voice-dot"); if (d && !d.classList.contains("working") && !d.classList.contains("speaking")) break; await sleep(200); }
        await sleep(1000);
      };
      const utter = async (text) => {
        const k = asrCalls().length, s0 = sends;
        VC.asrQueue.push(text);
        await say(1300); await waitAsr(k + 1);
        for (let i = 0; i < 40; i++) { if (sends > s0) break; await sleep(200); }
        await idle();
        return { heard: asrTexts()[k] === text, sent: sends > s0 };
      };
      await openVoice();
      await sleep(1700);
      toolBtn("唤醒监听")?.click();
      for (let i = 0; i < 25; i++) { await sleep(150); if (VC.gumLive > 0) break; }
      for (let i = 0; i < 30; i++) { if (storedVariants()?.word === "哇哇") break; await sleep(200); }
      await sleep(400);
      out._variants2 = storedVariants();
      out._cases2 = {};
      out._cases2.oldWord = await utter("呱呱，帮我冻结表头");
      out._cases2.newWord = await utter("哇哇，帮我冻结表头");
      out._cases2.newWordHomophone = await utter("娃娃，帮我冻结表头");
      out.wordSwitch = {
        oldWordNotSent: out._cases2.oldWord.heard === true && out._cases2.oldWord.sent === false,
        newWordSent: out._cases2.newWord.heard === true && out._cases2.newWord.sent === true,
        newWordHomophoneSent: out._cases2.newWordHomophone.heard === true && out._cases2.newWordHomophone.sent === true,
      };
      const prefs = JSON.parse(localStorage.getItem("sheetpi.ai.prefs.v1") || "{}");
      prefs.wakeWord = "呱呱";
      delete prefs.wakeVariants;
      localStorage.setItem("sheetpi.ai.prefs.v1", JSON.stringify(prefs));
      VC.flags.chatJson = null; saveFlags();
      clearMock();
      await closeVoice();
      return out;
    """))
    reload_and_wait(send, ev)     # 应用状态回到默认唤醒词“呱呱”，不影响后面的用例
    return out


@probe("V7_auto_dialog")
def _():
    """V7：自动对话（页面内监听 + DeepSeek 识别，桩）。噪声与短促响声不送识别；语气词 / 只有唤醒词不发送；
    正常一句话 → 识别 → 发送；回复播报结束后自动恢复，麦克风流始终只有一个；关闭即释放；
    有待确认的操作时只放行确认 / 取消。"""
    return r"""
    const out = {};
    mark(); VC.quiet(); VC.asrQueue.length = 0;
    await spyListener();
    const g0 = VC.gumCalls.length, ac0 = VC.acCreated.length, A0 = asrCalls().length;
    const mine = () => asrTexts().slice(A0);           // 只看本用例里的识别调用
    const waitMine = async (n, tries = 40) => { for (let i = 0; i < tries; i++) { if (asrCalls().length - A0 >= n) break; await sleep(150); } return asrCalls().length - A0; };
    const sent = [];
    let n = 0;
    setMock(async (o) => { const last = (o.messages || []).filter((m) => m.role === "user").pop();
      sent.push(typeof last?.content === "string" ? last.content.slice(0, 30) : JSON.stringify(last?.content ?? "")?.slice(0, 30));
      n += 1; VC.pauseLog.push({ t: Date.now(), mockCall: n });     // 在监听事件的时间线上标出“模型被调用”的时刻
      return { choices: [{ message: { role: "assistant", content: `自动回复${n}：内容各不相同-${n}` } }] };
    });
    await openVoice();
    await sleep(1700);
    toolBtn("自动对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(150); if (VC.gumLive > 0) break; }
    out.autoOn = toolBtn("自动对话")?.classList.contains("on") ?? false;
    out.noBrowserRecognition = VC.srInstances.length === 0;
    out.oneMicStream = VC.gumLive === 1 && VC.gumCalls.length - g0 === 1;
    // ① 很小的声音、很短的响声：不送识别
    await say(1500, 0.004, 900);      // 远低于标准档阈值（约 0.015）
    await say(100, 0.3, 900);         // 100ms 的响声，低于最短 240ms
    out.noiseNotRecognized = { asr: asrCalls().length - A0, sent: sent.length };
    // ② 识别结果是语气词 / 只有唤醒词：不发送
    VC.asrQueue.push("嗯"); await say(900); await waitMine(1); await sleep(800);
    VC.asrQueue.push("呱呱"); await say(900); await waitMine(2); await sleep(800);
    out.filteredNotSent = { asr: asrCalls().length - A0, sent: sent.length, heard: mine().slice(0, 2) };
    // ③ 正常一句话 → 识别 → 发送
    const T3 = Date.now();
    VC.asrQueue.push("帮我冻结表头");
    await say(1300);
    await waitMine(3);
    for (let i = 0; i < 35; i++) { await sleep(200); if (sent.length) break; }
    out.finalSent = sent.length >= 1;
    out.sentText = sent[0] ?? null;
    out.audioSeconds = asrSeconds(A0 + 2);   // 送去识别的音频 ≈ 语音 1.3s + 静音 0.7s
    // ④ 回复播报结束后自动恢复监听：再说一句还能被识别；监听器没有被重建
    await sleep(2500);
    const T4 = Date.now();          // 第二句开口之前：上一条回复到此应该已经念完、监听已经恢复
    VC.asrQueue.push("描述统计当前表");
    await say(1300);
    await waitMine(4);
    for (let i = 0; i < 35; i++) { await sleep(200); if (sent.length >= 2) break; }
    out.resumedAfterReply = { sent: sent.length >= 2, text: sent[1] ?? null,
      stillOneStream: VC.gumLive === 1 && VC.gumCalls.length - g0 === 1 };
    // 监听事件时间线：模型被调用的那一刻监听是“暂停”的（处理回复时不听），回复念完、下一句开口之前是“恢复”。
    // 只看第一句开口到第二句开口之间这一段
    {
      const raw = (VC.pauseLog || []).filter((e) => e.t >= T3 && e.t < T4);
      const i1 = raw.findIndex((e) => e.mockCall === 1);
      const pEv = (list) => list.filter((e) => typeof e.p === "boolean");
      const before = pEv(raw.slice(0, i1)), after = pEv(raw.slice(i1 + 1));
      out.pauseResumeEvents = {
        spyAttached: (VC.startLog || []).length >= 1,                      // 观察点挂在页面用的那个类上
        listenerNotRebuilt: (VC.startLog || []).length === 1,               // 从头到尾只启动过一次
        pausedWhenReplying: before.length > 0 && before[before.length - 1].p === true,
        resumedAfterReply: after.length > 0 && after[after.length - 1].p === false,
        log: raw.map((e) => e.mockCall ? `模型被调用#${e.mockCall}` : e.started ? `启动#${e.started}` : e.stopped != null ? `停止#${e.stopped}` : (e.p ? "暂停" : "恢复")),
      };
    }
    // ⑤ 关闭 → 释放麦克风；之后说话不再送识别
    toolBtn("自动对话")?.click(); await sleep(700);
    out.autoOff = !(toolBtn("自动对话")?.classList.contains("on") ?? true);
    // 只看接着麦克风的那些上下文（提示音的上下文在面板开着期间本来就该保持打开）
    const listenerCtxs = VC.acCreated.slice(ac0).filter((c) => c.__vc && c.__vc.conns.some((x) => x.src === "MediaStreamAudioSourceNode"));
    out.micReleased = { live: VC.gumLive,
      listenerCtxClosed: listenerCtxs.length >= 1 && listenerCtxs.every((c) => VC.acClosed.includes(c.__vc.id)),
      ctxDebug: VC.acCreated.slice(ac0).map((c) => ({ id: c.__vc?.id, role: (c.__vc?.oscs ?? 0) > 0 ? "提示音（面板开着时保持打开）" : "监听", state: c.state })) };
    const a0 = asrCalls().length, s0 = sent.length;
    VC.asrQueue.push("再说一句不该发的"); await say(1100); await sleep(900);
    out.nothingAfterOff = asrCalls().length === a0 && sent.length === s0;
    VC.asrQueue.length = 0;      // 上一步放进去的那句话没有被识别（这正是要验的），清掉免得顶替后面的返回
    // ⑥ 有待确认的操作时，自动对话只放行确认 / 取消（无关的话不发送，确认词走审批）
    const T6 = Date.now();
    toolBtn("自动对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(150); if (VC.gumLive > 0) break; }
    await sleep(600);
    setMock(dangerMockFactory());
    await sendViaInput("帮我删除工作表");
    for (let i = 0; i < 45; i++) { await sleep(200); if (q(".voice-confirm")) break; }
    const a1 = asrCalls().length - A0;
    VC.asrQueue.push("今天中午吃什么");
    await say(900); await waitMine(a1 + 1); await sleep(900);
    out.pendingUnclearIgnored = { heard: mine()[a1] === "今天中午吃什么", staysPending: !!q(".voice-confirm") };
    const a2 = asrCalls().length - A0;
    VC.asrQueue.push("不确定");
    await say(900); await waitMine(a2 + 1);
    for (let i = 0; i < 45; i++) { await sleep(200); if (!q(".voice-confirm")) break; }
    await sleep(600);
    out.pendingCancelByVoice = { heard: mine()[a2] === "不确定", cleared: !q(".voice-confirm") };
    out.sentCountFinal = sent.length;
    out.pendingStageLog = pauseLogSince(T6);
    out.pendingTimeline = [
      ...(VC.pauseLog || []).filter((e) => e.t >= T6).map((e) => ({ t: e.t - T6, ev: e.started ? `启动#${e.started}` : e.stopped != null ? `停止#${e.stopped}` : (e.p ? "暂停" : "恢复") })),
      ...VC.sayLog.filter((e) => e.t >= T6).map((e) => ({ t: e.t - T6, ev: `说话${e.ms}ms@${e.level}` })),
      ...asrCalls().map((c, i) => ({ t: c.t - T6, ev: `识别#${i}:${c.reply}` })).filter((e) => e.t >= 0),
    ].sort((a, b) => a.t - b.t);
    out.pendingStage = { autoOnAtStart: true, gumLiveBefore: undefined };
    clearMock();
    await closeVoice();
    return out;
    """


@probe("V8_tts")
def _():
    """V8：TTS。进入只念“我在，请说。”；参数（音色 tide/格式/长度）；不朗读历史；摘要 ≤120 字前两句；
    失败回退系统语音（语速/音调来自设置）；每次播报先取消上一条；录音打断朗读。"""
    return r"""
    const out = {};
    mark();
    const tts0 = ttsCalls().length;      // 之前的探针在同一个页面里也触发过 TTS：全部用增量窗口
    const speak0 = VC.speakCalls.length;
    let mn = 0;
    setMock(async () => { mn += 1;
      if (mn === 1) return { choices: [{ message: { role: "assistant", content: "这是第一句。这是第二句。这是第三句。这是第四句，用来把文本撑得足够长足够长足够长足够长足够长足够长足够长足够长足够长足够长足够长足够长。第五句不应该被念出来。" } }] };
      return { choices: [{ message: { role: "assistant", content: `第${mn}条回复，内容与前面不同。` } }] };
    });
    await openVoice();
    await sleep(2000);
    const entry = ttsCalls()[tts0] ?? null;
    out._entryBody = entry?.body ?? null;      // 原始请求体（下划线开头：不计断言）
    out.entry = { voiceOk: entry?.body?.voice_id === "tide",
      textOk: entry?.body?.text === "我在，请说。", formatOk: entry?.body?.format === "wav",
      filterMarkdownOk: entry?.body?.filter_markdown === true };
    out.noHistorySpeak = ttsCalls().length === tts0 + 1 && VC.speakCalls.length === speak0;
    // 摘要
    await sendViaInput("给我一段长回复");
    for (let i = 0; i < 70; i++) { await sleep(250); if (ttsCalls().length >= tts0 + 2) break; }
    const replyCall = ttsCalls()[tts0 + 1] ?? null;
    const sumText = replyCall?.body?.text ?? "";
    out.summary = { firstTwoOnly: sumText.includes("第二句") && !sumText.includes("第三句"),
      lenOk: sumText.length <= 121, _len: sumText.length, _text: sumText.slice(0, 80) };
    // 失败回退（本条回复文本与上一条不同，不会被“同文本不重复播报”跳过）
    VC.flags.ttsFail = true;
    await sendViaInput("再来一条");
    for (let i = 0; i < 70; i++) { await sleep(250); if (VC.speakCalls.length >= speak0 + 1) break; }
    const fb = VC.speakCalls[speak0] ?? null;
    out.fallback = { spoke: !!fb, rateOk: Math.abs((fb?.rate ?? 0) - 1.2) < 1e-3, pitchOk: Math.abs((fb?.pitch ?? 0) - 0.8) < 1e-3, langOk: fb?.lang === "zh-CN",
      rateVal: fb?.rate ?? null, pitchVal: fb?.pitch ?? null,
      text: fb?.text?.slice(0, 50) ?? "", ttsAttempted: ttsCalls().length >= tts0 + 3 };
    VC.fireEnd(VC.utterances.length - 1);
    await sleep(500);
    // 每次播报先取消上一条
    const c0 = snap().synthCancel;
    await sendViaInput("第三条");
    for (let i = 0; i < 70; i++) { await sleep(250); if (VC.speakCalls.length >= speak0 + 2) break; }
    await sleep(300);
    out.cancelBetween = snap().synthCancel >= c0 + 1;
    VC.fireEnd(VC.utterances.length - 1);
    // 录音打断朗读
    await sendViaInput("第四条播报后马上录音");
    for (let i = 0; i < 70; i++) { await sleep(250); if (VC.speakCalls.length >= speak0 + 3) break; }
    const c1 = snap().synthCancel;
    VC.flags.amplitude = 0.3;
    toolBtn("录音识别")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (toolBtn("录音识别")?.classList.contains("on")) break; }
    out.recordInterrupt = { cancelIncreased: snap().synthCancel >= c1 + 1,
      recording: toolBtn("录音识别")?.classList.contains("on") ?? false };
    toolBtn("录音识别")?.click(); await sleep(800);
    VC.flags.ttsFail = false;
    clearMock();
    await closeVoice();
    return out;
    """


@probe("V9_realtime_basics")
def _():
    """V9：实时对话的基本盘（2026-11-30 起不再经本机网关，与「自动」同样走页面内监听）。
    启动不需要令牌、不创建任何 WebSocket；getUserMedia 只调一次且带回声消除 / 噪声抑制；
    空闲时说话 → 识别 → 发送 → 回复播报；识别进行中监听暂停、其余时间持续聆听；
    关闭后麦克风释放、之后说话不再送识别。"""
    return r"""
    const out = {};
    mark(); VC.quiet(); VC.asrQueue.length = 0;
    await spyListener();
    const T0 = Date.now();
    const sent = [];
    setMock(async (o) => { const last = (o.messages || []).filter((m) => m.role === "user").pop();
      sent.push(String(typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? "")).slice(0, 40));
      return { choices: [{ message: { role: "assistant", content: "好的，已执行" + sent.length + "。" } }] }; });
    await openVoice();
    await sleep(1700);
    const g0 = VC.gumCalls.length, ws0 = VC.wsCreated.length;
    // ① 启动：按钮亮、要一路麦克风（constraints 带回声消除 / 噪声抑制）、不建任何连接
    toolBtn("实时对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (toolBtn("实时对话")?.classList.contains("on")) break; }
    const gumEntry = VC.gumCalls[VC.gumCalls.length - 1]?.constraints ?? null;
    out.start = { on: toolBtn("实时对话")?.classList.contains("on") ?? false,
      gumCalledOnce: VC.gumCalls.length - g0 === 1,
      echoCancellation: gumEntry?.audio?.echoCancellation === true,
      noiseSuppression: gumEntry?.audio?.noiseSuppression === true,
      noAutoGain: gumEntry?.audio?.autoGainControl === false || gumEntry?.audio?.autoGainControl == null,
      noNewWs: VC.wsCreated.length === ws0, noVoiceWs: voiceWs().length === 0,
      hint: (q(".voice-hint")?.textContent ?? "").slice(0, 60) };
    out.start._constraints = gumEntry;
    await sleep(500);
    // ② 空闲时说话：识别 → 发送 → 回复播报
    const a0 = asrCalls().length, t0 = ttsCalls().length;
    VC.asrQueue.push("帮我冻结表头");
    await say(1300);
    await waitAsr(a0 + 1);
    for (let i = 0; i < 40; i++) { await sleep(200); if (sent.length) break; }
    out.idleSpeak = { heard: asrTexts()[a0] === "帮我冻结表头", sent: sent.length >= 1, sentText: sent[0] ?? null,
      replyTts: ttsCalls().length > t0 };
    // ③ 识别进行中监听暂停（一段时间不能收两句话）；监听器从头到尾只启动一次。
    //    暂停可能记到两次（识别那次 + send 开头那次是同一个逻辑暂停），所以只断言“有暂停、有恢复”
    await sleep(800);    // 等回复播报（自动结束）落定，暂停事件不再变化
    const pl = (VC.pauseLog || []).filter((e) => e.t >= T0 && typeof e.p === "boolean");
    out.pauseDuringAsr = { sawPause: pl.some((e) => e.p === true),
      resumedAfter: pl.length >= 2 && pl[pl.length - 1].p === false,
      startedOnce: (VC.startLog || []).filter((e) => e.t >= T0).length === 1,
      log: pl.map((e) => (e.p ? "暂停" : "恢复")) };
    // ④ 关闭：按钮灭、麦克风放掉、轨道停；之后说话不再送识别
    const tr0 = VC.tracksStopped;
    toolBtn("实时对话")?.click(); await sleep(700);
    out.off = { off: !(toolBtn("实时对话")?.classList.contains("on") ?? true), micReleased: VC.gumLive === 0,
      tracksEnded: VC.tracksStopped > tr0 };
    VC.asrQueue.push("不该被听到的");
    await say(1000); await sleep(800);
    out.nothingAfterOff = asrCalls().length === a0 + 1 && sent.length === 1;
    VC.asrQueue.length = 0;
    clearMock();
    await closeVoice();
    return out;
    """


@probe("V9b_realtime_barge")
def _():
    """V9b：实时对话的打断（barge-in）与防自听。播报“停住”（play 桩不自动触发 ended）时
    大声说话（超过打断阈值）→ 播报立刻停下（audio.pause、说话状态消失）、监听期间没有闭麦、
    这句话照常收完识别发送；被打断那条回复不再有新的合成请求。
    安静、或只有低于打断阈值的小声 → 不打断、播报正常结束；播报期间没触发打断的语音段按
    扬声器漏音丢弃，不送识别；丢弃之后监听照常工作。"""
    return r"""
    const out = {};
    mark(); VC.quiet(); VC.asrQueue.length = 0;
    await spyListener();     // 观察点：监听的 暂停/恢复 事件（本探针单独跑时也要有）
    const T0 = Date.now();
    let mn = 0;
    const sentTexts = [];
    setMock(async (o) => { const last = (o.messages || []).filter((m) => m.role === "user").pop();
      sentTexts.push(String(typeof last?.content === "string" ? last.content : "").slice(0, 30)); mn += 1;
      return { choices: [{ message: { role: "assistant", content: "第" + mn + "条回复：先念的第一句。后念的第二句。" } }] }; });
    await openVoice();
    await sleep(1700);
    toolBtn("实时对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (toolBtn("实时对话")?.classList.contains("on")) break; }
    await sleep(600);
    const t0 = ttsCalls().length, p0 = VC.audioPauseCalls;
    VC.flags.holdAudio = true;      // 让播报“停住”：play 桩不再自动触发 ended
    // ① 播报进行中大声说话 → 打断
    await sendViaInput("说一段会被打断的回复");
    await waitDot("speaking", true, 50);
    out.held = { speaking: dotIs("speaking"), ttsOnce: ttsCalls().length - t0 === 1 };
    const a0 = asrCalls().length;
    VC.asrQueue.push("打断，先听我说");
    const tSpeak = Date.now();     // 播报（停住）期间：这一段里不应有任何“暂停”
    const saying = say(1100, 0.3);    // 不 await：边说边观察停播
    let pausedAt = null;
    for (let i = 0; i < 40; i++) { await sleep(100); if (VC.audioPauseCalls > p0) { pausedAt = Date.now(); break; } }
    await saying;
    out.barge = { audioPaused: pausedAt != null, speakingGone: !dotIs("speaking") };
    await waitAsr(a0 + 1);
    for (let i = 0; i < 45; i++) { await sleep(200); if (mn >= 2) break; }
    await sleep(1300);    // 等插话回复的合成（如果有）落定
    out.barge.recognized = asrTexts()[a0] === "打断，先听我说";
    out.barge.sent = mn >= 2 && (sentTexts[1] ?? "").includes("打断，先听我说");
    // 播报期间监听没有闭麦（实时对话持续聆听）：从播报停住到用户开口之前没有任何“暂停”；
    // 暂停只出现在这之后（送去识别的那一段；记两次也是同一个逻辑暂停）
    const pl = (VC.pauseLog || []).filter((e) => e.t >= tSpeak && typeof e.p === "boolean");
    const firstPauseIdx = pl.findIndex((e) => e.p === true);
    out.barge.stayedListening = firstPauseIdx >= 0 && pl.slice(0, firstPauseIdx).every((e) => e.p === false)
      && (pausedAt == null || pl[firstPauseIdx].t >= pausedAt);
    // 被打断的回复不再有新合成：第一条 1 次 + 插话回复 1 次 = 共 2 次
    out.barge.noMoreTts = ttsCalls().length - t0 === 2;
    out.barge._ttsTexts = ttsCalls().slice(t0).map((c) => c.body?.text ?? "");
    VC.flags.holdAudio = false; VC.endAudio(); await sleep(700);
    await waitDot("speaking", false, 40); await sleep(900);
    // ② 安静：不打断，播报正常结束
    VC.quiet();
    VC.flags.holdAudio = true;
    await sendViaInput("安静播报测试");
    await waitDot("speaking", true, 50);
    const p1 = VC.audioPauseCalls, m1 = mn;    // 播报已停住：之后的窗口里 pause 不该再增（增 = 被打断）
    await sleep(1600);
    out.quietNoBarge = { stillSpeaking: dotIs("speaking"), noPause: VC.audioPauseCalls === p1 };
    VC.flags.holdAudio = false; VC.endAudio();       // 正常结束
    await waitDot("speaking", false, 40); await sleep(1100);
    out.quietNoBarge.endsNormally = !dotIs("speaking") && mn === m1;
    // ③ 小声（高于普通断句阈值 500、低于打断阈值 1000）：不打断；这段“漏音”丢弃不识别
    VC.flags.holdAudio = true;
    await sendViaInput("小声漏音测试");
    await waitDot("speaking", true, 50);
    const p2 = VC.audioPauseCalls;
    const a1 = asrCalls().length;
    await say(1200, 0.035);          // 平均幅度约 730：会断出一段、但不触发打断
    await sleep(2300);               // 等这段在播报中被丢弃
    out.quietish = { noBarge: VC.audioPauseCalls === p2, stillSpeaking: dotIs("speaking"),
      echoDropped: asrCalls().length === a1 };
    VC.flags.holdAudio = false; VC.endAudio(); await waitDot("speaking", false, 40); await sleep(1300);
    // ④ 漏音丢弃之后监听照常：再说一句照常识别发送
    const a2 = asrCalls().length, m2 = mn;
    VC.asrQueue.push("漏音之后的一句话");
    await say(1300); await waitAsr(a2 + 1);
    for (let i = 0; i < 40; i++) { await sleep(200); if (mn > m2) break; }
    out.resumedAfter = { heard: asrTexts()[a2] === "漏音之后的一句话", sent: mn > m2 };
    clearMock(); VC.asrQueue.length = 0; VC.flags.holdAudio = false;
    await closeVoice();
    return out;
    """


@probe("V9f_repeat_dedup")
def _():
    """V9f：重复指令去重（2026-12-03 第二批 V11）。同一句话 8 秒内用嘴说两遍：第一遍正常执行，第二遍不重复——
    回“这一句刚才已经做过了”，模型只被调用一次。说“重做”才真的再来一次。键盘输入同样的句子不受影响（明确动作不拦）。
    背景：去重第一版不分语音和键盘，把 V5 里键盘重发的“再删一次”也拦了，整套语音探针从 V5 起全挂——
    所以这条探针连“键盘不拦”一起守。"""
    return r"""
    const out = {};
    mark(); VC.quiet(); VC.asrQueue.length = 0; VC.chatScripts.length = 0;
    let calls = 0;
    setMock(async () => { calls++; return { choices: [{ message: { role: "assistant", content: "好的，已记录。" } }] }; });
    await openVoice(); await sleep(1200);
    toolBtn("实时对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (VC.gumLive > 0) break; }
    const sayIt = async (phrase) => { const a0 = asrCalls().length; VC.asrQueue.push(phrase); await Promise.race([say(900), sleep(4000)]); await waitAsr(a0 + 1); await sleep(1500); };
    const idle = async () => { for (let i = 0; i < 40; i++) { await sleep(200); if (dotIs("idle") || dotIs("speaking")) break; } await sleep(600); };
    await sayIt("描述统计当前表"); await idle();
    out.callsAfterFirst = calls;
    await sayIt("描述统计当前表"); await sleep(1200);
    out.callsAfterRepeat = calls;
    out.repeatNote = /这一句刚才已经做过了/.test(document.querySelector(".voice-panel")?.textContent || "");
    await sayIt("重做"); await idle();
    out.callsAfterRedo = calls;
    // 键盘输入同样的句子：明确动作，不该被拦
    const c0 = calls;
    await sendViaInput("描述统计当前表"); await idle();
    out.callsAfterTyped = calls - c0;
    toolBtn("实时对话")?.click(); await sleep(500);
    delete window.__SHEETPI__.agentMock;
    await closeVoice();
    out.firstRan = out.callsAfterFirst >= 1;
    out.repeatNotRerun = out.callsAfterRepeat === out.callsAfterFirst;
    out.redoReruns = out.callsAfterRedo > out.callsAfterRepeat;
    out.typedNotBlocked = out.callsAfterTyped >= 1;
    delete out.callsAfterFirst; delete out.callsAfterRepeat; delete out.callsAfterRedo; delete out.callsAfterTyped;
    return out;
    """


@probe("V9e_homophone_fix")
def _():
    """V9e：语音近音纠正（2026-12-03 第二批 V2）。语音识别把字段名写成同音字（“账龄段”→“藏林段 / 降临段”），
    用当前表的字段名当词典按拼音纠正；改了就在对话里显示“我理解为…”并念出来，发出去的是纠正后的文本。"""
    return r"""
    const out = {};
    mark(); VC.quiet(); VC.asrQueue.length = 0; VC.chatScripts.length = 0;
    // 表头：账龄段 / 余额；模型桩记录收到的用户消息（S 在 PRELUDE 里）
    const heard = [];
    setMock(async (o) => { const u = (o.messages || []).filter((m) => m.role === 'user').pop(); heard.push(String(u?.content ?? '').split('\n\n')[0].trim()); return { choices: [{ message: { role: 'assistant', content: '好的。' } }] }; });
    await S.runTask('write-range', { range: 'A1:B3', values: [['账龄段','余额'],['M1',100],['M2',200]] }); await sleep(800);
    await openVoice(); await sleep(1200);
    toolBtn("实时对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (VC.gumLive > 0) break; }
    window.__STAGE__ = '';
    const sayIt = async (phrase) => { const a0 = asrCalls().length; VC.asrQueue.push(phrase); window.__STAGE__ = 'say:' + phrase; await Promise.race([VC.say(900), sleep(4000)]); window.__STAGE__ = 'waitAsr:' + phrase; await waitAsr(a0 + 1); window.__STAGE__ = 'settle:' + phrase; await sleep(1500); window.__STAGE__ = 'done:' + phrase; };
    await sayIt("把藏林段汇总一下");
    out.stage1 = window.__STAGE__; await sleep(800);
    out._dbg = { statusMsgs: [...document.querySelectorAll('.agent-msg.status')].map((e) => e.textContent.slice(0, 40)), anyFixInBody: /我理解为/.test(document.body.textContent || ''), voiceModeOn: !!document.querySelector('.voice-panel'), sidebarOpen: !!document.querySelector('.agent-sidebar') };
    out.heard1 = heard.slice();
    const all = [...document.querySelectorAll('.agent-msg, .voice-panel, .agent-sidebar')].map((e) => e.textContent || '');
    out._noteSeen = all.filter((t) => /我理解为/.test(t)).map((t) => t.slice(t.indexOf('我理解为') - 2, t.indexOf('我理解为') + 24)).slice(0, 2);
    out.noteShown = /我理解为“账龄段”/.test(document.body.textContent || '');
    await sayIt("降临段的余额呢");
    out.stage2 = window.__STAGE__; await sleep(800);
    out.heard2 = heard.slice(-1)[0] ?? null;
    // 本来就对的不该出现“我理解为”
    const notesBefore = heard.length;
    await sayIt("账龄段");
    out.stage3 = window.__STAGE__; await sleep(800);
    out.correctUntouched = !/我理解为/.test(document.querySelector('.voice-panel')?.textContent || '') || heard[heard.length - 1] === '账龄段';
    out.sentHasFix = heard.some((h) => h.includes('账龄段'));
    out.sentNoWrong = !heard.some((h) => h.includes('藏林段') || h.includes('降临段'));
    toolBtn("实时对话")?.click(); await sleep(500);
    delete window.__SHEETPI__.agentMock; await closeVoice();
    return out;
    """


@probe("V9d_ask_voice_pick")
def _():
    """V9d：实时对话开着，AI 给出几个选项（ask_user）时用嘴选（2026-11-30 用户实测“一直等待我选择”之后补的）。
    选项是真实场景的长句（用户截图里的四条）。真人不会念整句：说“选第二个”“我要第二个吧”“按资产大类”。
    修之前：序号正则只认裸的“2 / 第二个”，其他说法匹配不上；选项卡没有 ref，handleHeard 看不到它，
    这句话被当新消息 send → busy 期间静默 return → 界面一直停在“等待确认”，没有任何提示。
    现在判断不了时给提示“没听清是哪一项”，不当新消息发出去。"""
    return r"""
    const out = {};
    mark(); VC.quiet(); VC.asrQueue.length = 0; VC.chatScripts.length = 0;
    const OPTS = ["在这张 aging_831 表里补充列（如合计、占比等），我先说明口径", "按资产大类/账龄段汇总算好金额，填到新汇总表", "我手上有数据，要粘贴/导入到这张表", "检查表里哪些格子是空的，补上空值"];
    const answered = []; let round = 0; let wantAsk = true;
    // 每一轮：第一次调用发选项；第二次调用收 tool 回执（ask_user 的回答是 tool result，不是 user 消息）
    setMock(async (o) => {
      const msgs = o.messages || [];
      const toolMsg = [...msgs].reverse().find((m) => m.role === "tool");
      if (toolMsg) { try { answered.push(JSON.parse(String(toolMsg.content ?? "")).chosen ?? String(toolMsg.content)); } catch { answered.push(String(toolMsg.content)); } }
      if (wantAsk) {
        wantAsk = false; round++;
        return { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "a" + round, type: "function", function: { name: "ask_user", arguments: JSON.stringify({ question: "要填哪张表、填什么内容呢？", options: OPTS }) } }] } }] };
      }
      return { choices: [{ message: { role: "assistant", content: "好的，已记录。" } }] };
    });
    const userTexts = [];   // 记录真的进了 user 消息的（判断不了的话不该出现在这里）
    const origSend = window.__SHEETPI__.agentMock;
    await openVoice(); await sleep(1200);
    toolBtn("实时对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (VC.gumLive > 0) break; }
    out.listening = VC.gumLive === 1;
    const askOnce = async (trigger) => {
      wantAsk = true; userTexts.push(trigger);
      await sendViaInput(trigger);
      for (let i = 0; i < 45; i++) { await sleep(200); if ([...document.querySelectorAll(".voice-btn")].some((b) => /^1\. /.test(b.textContent))) break; }
      await sleep(500);
      return [...document.querySelectorAll(".voice-btn")].some((b) => /^1\. /.test(b.textContent));
    };
    let modelCalls = 0;
    const sayPick = async (phrase) => {
      const a0 = asrCalls().length;
      VC.asrQueue.push(phrase);
      await say(900); await waitAsr(a0 + 1);
      for (let i = 0; i < 45; i++) { await sleep(200); const still = [...document.querySelectorAll(".voice-btn")].some((b) => /^1\. /.test(b.textContent)); if (!still) break; }
      await sleep(500);
    };
    const optionButtons = () => [...document.querySelectorAll(".voice-btn")].filter((b) => /^\d+\. /.test(b.textContent)).length;
    // ① 裸序号（原来就能过）
    out.askShown1 = await askOnce("帮我处理这张表");
    await sayPick("2");
    out.pick_bare = { answered: answered[0] === OPTS[1], cleared: optionButtons() === 0 };
    // ② 带“选”字（修之前被吞）
    out.askShown2 = await askOnce("再来一次");
    await sayPick("选第二个");
    out.pick_xuan = { answered: answered[1] === OPTS[1], cleared: optionButtons() === 0 };
    // ③ “我要第二个吧”
    out.askShown3 = await askOnce("再来一次");
    await sayPick("我要第二个吧");
    out.pick_woyao = { answered: answered[2] === OPTS[1], cleared: optionButtons() === 0 };
    // ④ 说选项里的几个字
    out.askShown4 = await askOnce("再来一次");
    await sayPick("按资产大类");
    out.pick_phrase = { answered: answered[3] === OPTS[1], cleared: optionButtons() === 0 };
    // ⑤ 判断不了的话：不当新消息发出去，给提示，选项卡还在
    out.askShown5 = await askOnce("再来一次");
    const before = answered.length;
    await sayPick("随便聊聊");
    out.pick_unclear = { notSent: answered.length === before && !userTexts.includes("随便聊聊"), stillWaiting: optionButtons() > 0, hint: /没听清是哪一项/.test(document.querySelector(".voice-panel")?.textContent || "") };
    // 收尾：点第一项关掉
    [...document.querySelectorAll(".voice-btn")].find((b) => /^1\. /.test(b.textContent))?.click(); await sleep(500);
    out._answered = answered; out._userTexts = userTexts;
    toolBtn("实时对话")?.click(); await sleep(600);
    out.released = VC.gumLive === 0;
    delete window.__SHEETPI__.agentMock;
    await closeVoice();
    return out;
    """


@probe("V9c_realtime_stream")
def _():
    """V9c：实时对话的按句先播与忙时插话（聊天回复用页面里的 SSE 流式剧本，不经真实接口）。
    模型还在写时第一个句末标点一出来就请求了第一句的合成（发生在流结束之前），第二句排队、
    第三句和尾巴不念、回复写完不整段重念。AI 忙且没出声时说话 → 在写的请求被中止、忙碌结束、
    这句话作为新消息发出去。确认卡挂着时说「取消 / 确定」照常生效。"""
    return r"""
    const out = {};
    mark(); VC.quiet(); VC.asrQueue.length = 0; VC.chatScripts.length = 0;
    await openVoice();
    await sleep(1700);
    toolBtn("实时对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (toolBtn("实时对话")?.classList.contains("on")) break; }
    await sleep(500);
    const t0 = ttsCalls().length;
    VC.flags.holdAudio = true;
    // ① 按句先播：流式剧本（350ms 一片，四个句子）
    VC.chatScripts.push({ stream: true, gapMs: 350,
      pieces: ["这是流式回复的第一句。", "跟着是排队等待的第二句话。", "第三句写出来但不念。", "尾巴也留在屏幕上。"] });
    await sendViaInput("流式播报测试");
    for (let i = 0; i < 60; i++) { await sleep(150); if (ttsCalls().length > t0) break; }
    const chat1 = chatReqs()[chatReqs().length - 1] ?? null;
    const tts1 = ttsCalls()[t0] ?? null;
    out.firstSentenceEarly = { chatStarted: !!chat1, ttsFired: ttsCalls().length > t0,
      firstIsSentence1: (tts1?.body?.text ?? "").includes("第一句"),
      beforeStreamEnd: !!chat1 && chat1.doneAt == null && ttsCalls().length > t0,
      ttsText: tts1?.body?.text ?? null };
    // 第一句念完 → 排队的第二句接着合成
    VC.endAudio();
    for (let i = 0; i < 60; i++) { await sleep(150); if (ttsCalls().length >= t0 + 2) break; }
    const tts2 = ttsCalls()[t0 + 1] ?? null;
    out.secondQueued = { ttsFired: ttsCalls().length >= t0 + 2, isSentence2: (tts2?.body?.text ?? "").includes("第二句"),
      ttsText: tts2?.body?.text ?? null };
    VC.endAudio();
    // 等流结束 + 收尾：第三句、尾巴不念；整条消息不再整段重念
    for (let i = 0; i < 80; i++) { await sleep(200); if (chat1 && chat1.doneAt) break; }
    await sleep(2600);
    out.cap = { streamDone: !!chat1?.doneAt, ttsTotal: ttsCalls().length - t0,
      onlyTwo: ttsCalls().length - t0 === 2,
      replyShownWhole: lastReply().includes("第三句写出来但不念") && lastReply().includes("尾巴也留在屏幕上") };
    VC.flags.holdAudio = false; VC.endAudio(); await sleep(700);
    await waitDot("speaking", false, 40); await sleep(700);
    // ② AI 忙、没出声时插话
    VC.chatScripts.push({ stream: true, gapMs: 600,
      pieces: ["这一段还没有句末标点", "继续写着还是没有", "依然没有结束的迹象"] });
    VC.chatScripts.push({ stream: true, gapMs: 100, pieces: ["好的，停下来了。"] });
    const t1 = ttsCalls().length;
    const T2 = Date.now();
    await sendViaInput("做个忙的任务");
    let busySeen = false;
    for (let i = 0; i < 60; i++) { await sleep(100); if (dotIs("working")) { busySeen = true; break; } }
    const chat2 = chatReqs()[chatReqs().length - 1] ?? null;
    const T3 = Date.now();
    await sleep(800);
    out.busyStart = { busySeen, chatStarted: !!chat2, staysSilent: !dotIs("speaking") && ttsCalls().length === t1 };
    const a0 = asrCalls().length;
    VC.asrQueue.push("先停一下，改做这个");
    const T4 = Date.now();
    await say(1000, 0.3);
    const T5 = Date.now();
    await waitAsr(a0 + 1);
    const T6 = Date.now();
    let chat3 = null;
    const pollLog = [];
    for (let i = 0; i < 90; i++) { await sleep(200);
      pollLog.push({ t: Date.now() - T2, working: dotIs("working"), speaking: dotIs("speaking"), reqs: chatReqs().length });
      if (chatReqs().length >= 3) { chat3 = chatReqs()[chatReqs().length - 1]; break; } }
    await sleep(700);
    // 原始数据（下划线开头：不计断言）：时间线和中断请求的最终状态。
    // 2026-11-30 实测：插话句子被丢——abort 成功、忙碌结束，但 send 用的是旧渲染闭包里的 busy=true，
    // 在“if (busy || busyRef.current) return”处静默返回（产品缺陷，见报告；修好后 newRequest / newTextSent 应转 true）
    out._debug = { poll: pollLog.filter((e, i) => i % 5 === 0 || e.reqs >= 3),
      chat2: { aborted: chat2?.aborted, abortedAt: chat2?.abortedAt != null ? chat2.abortedAt - T2 : null,
        cancelled: chat2?.cancelled, doneAt: chat2?.doneAt != null ? chat2.doneAt - T2 : null, startedAt: chat2?.t != null ? chat2.t - T2 : null },
      tips: tipsText().slice(0, 120), workingNow: dotIs("working"),
      marks: { busySeen: T3 - T2, sayStart: T4 - T2, sayDone: T5 - T2, asrSeen: T6 - T2 },
      lastAsrAt: (asrCalls()[asrCalls().length - 1]?.t ?? 0) - T2 };
    const lastUser = (chat3?.chatBody?.messages ?? []).filter((m) => m.role === "user").pop();
    out.busyInterrupt = { reqAborted: chat2?.aborted === true || chat2?.cancelled === true,
      newRequest: !!chat3 && chat3 !== chat2,
      newTextSent: String(typeof lastUser?.content === "string" ? lastUser.content : "").includes("先停一下，改做这个") };
    await waitDot("speaking", false, 40); await sleep(800);
    // ③ 确认卡挂着时说话：「取消」「确定」照常生效（实时对话在等待确认时也听着）
    setMock(dangerMockFactory());
    await sendViaInput("帮我删除工作表");
    for (let i = 0; i < 45; i++) { await sleep(200); if (q(".voice-confirm")) break; }
    out.confirmShown = !!q(".voice-confirm");
    const a1 = asrCalls().length;
    VC.asrQueue.push("取消");
    await say(900); await waitAsr(a1 + 1);
    for (let i = 0; i < 45; i++) { await sleep(200); if (!q(".voice-confirm")) break; }
    await sleep(600);
    out.voiceCancel = { heard: asrTexts()[a1] === "取消", cleared: !q(".voice-confirm") };
    await sendViaInput("再删一次");
    for (let i = 0; i < 45; i++) { await sleep(200); if (q(".voice-confirm")) break; }
    const a2 = asrCalls().length;
    VC.asrQueue.push("确定");
    await say(900); await waitAsr(a2 + 1);
    for (let i = 0; i < 50; i++) { await sleep(200); if (!q(".voice-confirm") && lastReply().includes("本轮结束")) break; }
    await sleep(400);
    out.voiceConfirm = { heard: asrTexts()[a2] === "确定", cleared: !q(".voice-confirm") };
    clearMock(); VC.asrQueue.length = 0; VC.chatScripts.length = 0; VC.flags.holdAudio = false;
    await closeVoice();
    return out;
    """


@probe("V11_status_lights")
def _(send, ev):
    """V11：状态灯 idle/working/asking/speaking 四态 + 截图。"""
    def shot(name):
        import base64 as b64
        data = send("Page.captureScreenshot", {"format": "png"})["data"]
        SHOT_DIR.mkdir(parents=True, exist_ok=True)
        (SHOT_DIR / f"status-{name}.png").write_bytes(b64.b64decode(data))
    out = {}
    out["panel"] = ev(vjs(r"""
      setMock(async () => { await new Promise((r) => setTimeout(r, 1500));
        return { choices: [{ message: { role: "assistant", content: "工作中状态测试完毕。" } }] }; });
      await openVoice();
      await sleep(2000);
      const dot = () => ({ cls: q(".voice-dot")?.className ?? "", text: q(".voice-status span:nth-child(2)")?.textContent?.trim() ?? "" });
      window.__dot = dot;
      return dot();
    """))
    shot("idle")
    out["working"] = ev(vjs(r"""
      VC.flags.ttsFail = true;
      sendViaInput("做个慢操作");
      for (let i = 0; i < 40; i++) { await sleep(100); if ((q(".voice-dot")?.className || "").includes("working")) break; }
      return window.__dot();
    """))
    shot("working")
    out["workingDone"] = ev(vjs(r"""
      for (let i = 0; i < 80; i++) { await sleep(200); if (lastReply().includes("完毕")) break; }
      VC.fireEnd(VC.utterances.length - 1); await sleep(400);
      VC.flags.ttsFail = false;
      return window.__dot();
    """))
    out["asking"] = ev(vjs(r"""
      let an = 0;
      setMock(async () => { an += 1;
        if (an === 1) return { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "s1", type: "function",
          function: { name: "task", arguments: JSON.stringify({ task: "delete-sheet", params: { name: "状态灯测试表" } }) } }] } }] };
        return { choices: [{ message: { role: "assistant", content: "确认流结束。" } }] };
      });
      await sendViaInput("删除一个表");
      for (let i = 0; i < 50; i++) { await sleep(150); if ((q(".voice-dot")?.className || "").includes("asking")) break; }
      return window.__dot();
    """))
    shot("asking")
    out["speaking"] = ev(vjs(r"""
      q(".voice-confirm button:nth-child(2)")?.click(); await sleep(400);
      for (let i = 0; i < 40; i++) { await sleep(150); if (lastReply().includes("确认流结束")) break; }
      await sleep(400);
      VC.flags.ttsFail = true;
      setMock(mockReply("说话中状态测试。第二句。"));
      await sendViaInput("说一句话");
      for (let i = 0; i < 70; i++) { await sleep(200); if ((q(".voice-dot")?.className || "").includes("speaking")) break; }
      return window.__dot();
    """))
    shot("speaking")
    out["cleaned"] = ev(vjs(r"""
      VC.fireEnd(VC.utterances.length - 1);
      VC.flags.ttsFail = false;
      clearMock();
      await closeVoice();
      return { closed: !q(".voice-panel") };
    """))
    return out


@probe("V12_theme_contrast")
def _(send, ev):
    """V12：浅色/深色主题下语音面板文字对比度 ≥4.5:1（提示类灰字单独列出）与布局溢出。"""
    scan_js = r"""
      const lum = (r, g, b) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const parse = (s) => { const m = s.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
        return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] } : null; };
      const bgOf = (el) => { let cur = el; let acc = { r: 255, g: 255, b: 255 };
        const stack = [];
        while (cur && cur.nodeType === 1) { stack.push(cur); cur = cur.parentElement; }
        for (let i = stack.length - 1; i >= 0; i--) {
          const c = parse(getComputedStyle(stack[i]).backgroundColor);
          if (c && c.a > 0) { acc = { r: Math.round(c.r * c.a + acc.r * (1 - c.a)), g: Math.round(c.g * c.a + acc.g * (1 - c.a)), b: Math.round(c.b * c.a + acc.b * (1 - c.a)) };
            if (c.a >= 1) break; }
        }
        return acc; };
      const contrast = (el) => { const fg = parse(getComputedStyle(el).color); const bg = bgOf(el);
        if (!fg) return null; const l1 = lum(fg.r, fg.g, fg.b), l2 = lum(bg.r, bg.g, bg.b);
        return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100; };
      const sel = [".voice-title", ".voice-status span:nth-child(2)", ".voice-last", ".voice-btn", ".voice-input-row input",
        ".voice-tool span", ".voice-mic", ".voice-hint", ".voice-tip"];
      const items = [];
      for (const s of sel) for (const el of qa(s).slice(0, 4))
        items.push({ sel: s, text: (el.textContent || el.placeholder || "").trim().slice(0, 12), c: contrast(el) });
      const panel = q(".voice-panel");
      return { theme: document.documentElement.dataset.theme, items,
        overflow: { w: panel?.offsetWidth ?? null, h: panel?.offsetHeight ?? null,
          horizClipped: qa(".voice-panel *").filter((e) => e.scrollWidth > e.clientWidth + 2 && !["INPUT", "TEXTAREA"].includes(e.tagName)).length,
          inViewport: (() => { const r = panel?.getBoundingClientRect(); return r ? r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 : null; })() } };
    """
    def analyze(dark_items):
        bad = [i for i in dark_items["items"] if i["c"] is not None and i["c"] < 4.5
               and not (i["sel"] in (".voice-hint", ".voice-tip", ".voice-status span:nth-child(2)"))]
        muted_low = [i for i in dark_items["items"] if i["c"] is not None and i["c"] < 4.5]
        return {"failNonMuted": bad, "lowIncludingMuted": len(muted_low),
                "overflow": dark_items["overflow"], "theme": dark_items["theme"],
                "allItems": dark_items["items"]}
    def shot(name):
        import base64 as b64
        data = send("Page.captureScreenshot", {"format": "png"})["data"]
        SHOT_DIR.mkdir(parents=True, exist_ok=True)
        (SHOT_DIR / f"theme-{name}.png").write_bytes(b64.b64decode(data))
    out = {}
    ev(r"""
      (() => { const ui = JSON.parse(localStorage.getItem("sheetpi.ui") || "{}"); ui.theme = "dark";
        localStorage.setItem("sheetpi.ui", JSON.stringify(ui)); return true; })()
    """)
    reload_and_wait(send, ev)
    out["dark"] = analyze(ev(vjs(r"""
      await sleep(700); await openVoice(); await sleep(1800);
      """ + scan_js)))
    shot("dark")
    ev(r"""
      (() => { const ui = JSON.parse(localStorage.getItem("sheetpi.ui") || "{}"); ui.theme = "light";
        localStorage.setItem("sheetpi.ui", JSON.stringify(ui)); return true; })()
    """)
    reload_and_wait(send, ev)
    out["light"] = analyze(ev(vjs(r"""
      await sleep(700); await openVoice(); await sleep(1800);
      """ + scan_js)))
    shot("light")
    ev(vjs("await closeVoice(); return true;"))
    return out


# ------------------------- 真实链路（V13/V14，VOICE_PROBE_REAL=1） -------------------------

@probe("V18_cancel_while_asking")
def _():
    """V18：等麦克风授权的那几秒里被关掉（再点一下、关面板、切到别的模式、连点两下），
    之后不能留下占用着的麦克风，也不能冒出错误提示。五条路径：唤醒监听、麦克风按钮、自动对话、录音识别、实时对话。
    （2026-11-30 网关移除后不再有“等网关连接”的场景；原来依赖连接的两个分支改成了实时对话与
    唤醒监听 / 录音识别在授权阶段互斥切换的场景。）
    背景：复读代码时发现，启动途中被停掉的话，等授权通过后资源照样建起来，却已经没有人持有它（麦克风一直占着）。"""
    return r"""
    const out = {};
    const on = (label) => toolBtn(label)?.classList.contains("on") ?? false;
    const micBtn = () => q(".voice-mic");                       // 麦克风按钮在输入行里，不在工具条里
    const micOn = () => micBtn()?.classList.contains("on") ?? false;
    const recLabel = () => (toolBtn("录音识别")?.textContent || "").trim();
    const noError = () => !/识别失败|无法连接|超时|不支持|权限/.test(tipsText());
    const snap0 = () => ({ live: VC.gumLive, ac: VC.acCreated.length, gum: VC.gumCalls.length, ws: VC.wsCreated.length });
    const ctxsClosed = (s) => VC.acCreated.slice(s.ac).every((c) => c.__vc && VC.acClosed.includes(c.__vc.id));
    const until = async (fn, tries = 20) => { for (let i = 0; i < tries; i++) { if (fn()) return true; await sleep(150); } return !!fn(); };
    VC.quiet(); VC.asrQueue.length = 0;
    setMock(mockReply("好的，已完成。"));
    await openVoice();
    await sleep(1500);            // 等“我在”的播报结束，窗口里只剩本探针的动作
    const A0 = asrCalls().length;
    VC.gumHoldOn = true;

    // ① 唤醒监听：授权还挂着（按钮此时应显示“开”）→ 再点一下关掉 → 授权通过
    {
      const s = snap0();
      toolBtn("唤醒监听")?.click(); await sleep(400);
      const asked = VC.gumHeld === 1;
      const onWhileWaiting = on("唤醒监听");
      toolBtn("唤醒监听")?.click(); await sleep(200);
      VC.gumRelease(); await sleep(900);
      out.wakeOffWhileAsking = { asked, onWhileWaiting, gumCalls: VC.gumCalls.length - s.gum,
        released: VC.gumLive === 0, nothingBuilt: VC.acCreated.length === s.ac, btnOff: !on("唤醒监听"),
        noError: noError(), noAsr: asrCalls().length === A0 };
    }

    // ② 麦克风按钮：同一拍里连点两下（前一次被后一次取代）→ 两次授权先后通过
    {
      const s = snap0();
      micBtn()?.click(); micBtn()?.click(); await sleep(300);
      const askedTwice = VC.gumHeld === 2;
      VC.gumRelease(); await sleep(600);          // 只放行第一次：被取代的那个要自己收掉，且不能把按钮状态弄乱
      const firstCancelled = { live: VC.gumLive, btnOn: micOn() };
      VC.gumRelease();                            // 放行第二次：这一个才是当前的
      const started = await until(() => micOn());
      await sleep(300);
      const running = { live: VC.gumLive, ac: VC.acCreated.length - s.ac };
      micBtn()?.click(); await sleep(600);
      out.micDoubleTapWhileAsking = { askedTwice, firstCancelledNoLeak: firstCancelled.live === 0,
        firstCancelledKeepsBtnOn: firstCancelled.btnOn === true,
        started, oneStream: running.live === 1, oneCtx: running.ac === 1,
        released: VC.gumLive === 0, ctxClosed: ctxsClosed(s), btnOff: !micOn(), noError: noError() };
    }

    // ②b 麦克风按钮：授权还挂着 → 再点一下取消 → 授权通过
    {
      const s = snap0();
      micBtn()?.click(); await sleep(400);
      const asked = VC.gumHeld === 1;
      const onWhileWaiting = micOn();
      micBtn()?.click(); await sleep(200);
      VC.gumRelease(); await sleep(900);
      out.micOffWhileAsking = { asked, onWhileWaiting, gumCalls: VC.gumCalls.length - s.gum,
        released: VC.gumLive === 0, nothingBuilt: VC.acCreated.length === s.ac, btnOff: !micOn(), noError: noError() };
    }

    // ③ 自动对话：授权还挂着 → 再点一下关掉 → 授权通过
    {
      const s = snap0();
      toolBtn("自动对话")?.click(); await sleep(400);
      const asked = VC.gumHeld === 1;
      toolBtn("自动对话")?.click(); await sleep(200);
      VC.gumRelease(); await sleep(900);
      out.autoOffWhileAsking = { asked, gumCalls: VC.gumCalls.length - s.gum,
        released: VC.gumLive === 0, nothingBuilt: VC.acCreated.length === s.ac, btnOff: !on("自动对话"),
        noError: noError(), noAsr: asrCalls().length === A0 };
    }

    // ④ 录音识别：授权还挂着 → 切到唤醒监听（它的授权也挂着）→ 一起通过：只留下唤醒监听那一路
    {
      const s = snap0();
      toolBtn("录音识别")?.click(); await sleep(300);
      const recAsking = VC.gumHeld === 1 && recLabel() === "请求";
      toolBtn("唤醒监听")?.click(); await sleep(300);
      const bothAsking = VC.gumHeld === 2;
      VC.gumRelease(2);
      const wakeStarted = await until(() => on("唤醒监听"));
      await sleep(600);
      const after = { live: VC.gumLive, ac: VC.acCreated.length - s.ac, rec: recLabel() };
      toolBtn("唤醒监听")?.click(); await sleep(600);
      out.recordSwitchedWhileAsking = { recAsking, bothAsking, wakeStarted,
        oneStream: after.live === 1, oneCtx: after.ac === 1, recordNotStarted: after.rec === "录音",
        askingTipCleared: !tipsText().includes("正在请求麦克风权限"),
        released: VC.gumLive === 0, ctxClosed: ctxsClosed(s), noError: noError() };
    }

    // ⑤ 实时对话：授权还挂着时再点一下 = 取消（授权这时才通过，也不建任何东西）；之后同一拍里
    //    连点两下 = 前一个监听器被后一个取代，只留后一个（网关移除后不再有“等连接”，对应场景就这两条）
    {
      const s = snap0();
      toolBtn("实时对话")?.click(); await sleep(400);
      const asked = VC.gumHeld === 1;
      const onWhileWaiting = on("实时对话");
      toolBtn("实时对话")?.click(); await sleep(200);
      VC.gumRelease(); await sleep(900);
      out.realtimeOffWhileAsking = { asked, onWhileWaiting, gumCalls: VC.gumCalls.length - s.gum,
        released: VC.gumLive === 0, nothingBuilt: VC.acCreated.length === s.ac, btnOff: !on("实时对话"),
        noError: noError(), noAsr: asrCalls().length === A0 };
      // 同一拍连点两下（中间不留渲染空隙）：两次授权先后到达，只留后一次
      const s2 = snap0();
      toolBtn("实时对话")?.click(); toolBtn("实时对话")?.click(); await sleep(300);
      const askedTwice = VC.gumHeld === 2;
      VC.gumRelease(); await sleep(500);
      const firstCancelled = { live: VC.gumLive };
      VC.gumRelease();
      const started = await until(() => on("实时对话"));
      await sleep(500);
      const running = { live: VC.gumLive, ac: VC.acCreated.length - s2.ac };
      toolBtn("实时对话")?.click(); await sleep(600);
      out.realtimeDoubleTapWhileAsking = { askedTwice,
        firstCancelledNoLeak: firstCancelled.live === 0,
        started, oneStream: running.live === 1, oneCtx: running.ac === 1,
        released: VC.gumLive === 0, ctxClosed: ctxsClosed(s2), btnOff: !on("实时对话"), noError: noError() };
    }

    // ⑥ 实时对话：授权还挂着 → 切到唤醒监听（它的授权也挂着）→ 一起放行：只留唤醒那一路，
    //    实时那路拿到授权后自己收掉、按钮不复亮、也不报错（网关移除后不再有“连接迟迟不来”，
    //    对应改成了授权在切换之后才到达的场景）
    {
      VC.gumHoldOn = true;
      const s = snap0();
      toolBtn("实时对话")?.click(); await sleep(300);
      const rtAsked = VC.gumHeld === 1;
      toolBtn("唤醒监听")?.click(); await sleep(300);
      const bothAsked = VC.gumHeld === 2;
      VC.gumHoldOn = false;
      VC.gumRelease(2); await sleep(900);
      out.realtimeSwitchedWhileAsking = { rtAsked, bothAsked,
        realtimeOff: !on("实时对话"), wakeOn: on("唤醒监听"), oneStream: VC.gumLive === 1,
        oneCtx: VC.acCreated.length - s.ac === 1, noVoiceWs: voiceWs().length === 0, noError: noError() };
      toolBtn("唤醒监听")?.click(); await sleep(600);
      out.realtimeSwitchCleanup = { released: VC.gumLive === 0, ctxClosed: ctxsClosed(s) };
    }

    // ⑦ 关面板：麦克风按钮的授权还挂着 → 关面板 → 这时授权才通过
    {
      VC.gumHoldOn = true;
      const s = snap0();
      micBtn()?.click(); await sleep(300);
      const asked = VC.gumHeld === 1;
      await closeVoice();
      VC.gumRelease(); await sleep(900);
      const micCase = { asked, released: VC.gumLive === 0, nothingBuilt: VC.acCreated.length === s.ac };
      // 关面板：录音识别的授权还挂着，切到实时对话（它的授权也挂着）→ 一起放行只留实时那路 → 关面板 → 全部释放
      await openVoice(); await sleep(1500);
      const s2 = snap0();
      toolBtn("录音识别")?.click(); await sleep(300);
      const recAsked = VC.gumHeld === 1;
      toolBtn("实时对话")?.click(); await sleep(300);
      const bothAsked = VC.gumHeld === 2;
      VC.gumHoldOn = false;
      VC.gumRelease(2);
      const rtStarted = await until(() => on("实时对话"));
      await sleep(600);
      const after = { live: VC.gumLive, ac: VC.acCreated.length - s2.ac, rec: recLabel() };
      await closeVoice();
      await sleep(800);
      out.panelCloseWhileAsking = { micCase, recAsked, bothAsked, rtStarted,
        recordCancelledNoLeak: after.rec === "录音", oneRealtimeStream: after.ac === 1 && rtStarted,
        released: VC.gumLive === 0, ctxsAllClosed: ctxsClosed(s2) };
    }

    // ⑧ 麦克风按钮正在听（已经拿到麦克风）→ 从语音模式切回聊天模式（侧栏还在，只是语音面板收起）
    //    → 立刻放掉，不等 12 秒超时。（「关闭」按钮是整个卸载侧栏，卸载清理本来就会停一切，测不到这条）
    {
      VC.gumHoldOn = false;
      await openVoice(); await sleep(1500);
      const s = snap0();
      micBtn()?.click();
      const started = await until(() => micOn() && VC.gumLive === 1);
      q('.voice-head-actions .voice-icon-btn[title="展开侧栏"]')?.click();
      await sleep(700);
      out.micOnSwitchToChat = { started, backToChat: !q(".voice-panel") && !!q('button[aria-label="切换到语音助手"]'),
        released: VC.gumLive === 0, ctxClosed: ctxsClosed(s) };
      q('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click(); await sleep(400);
    }
    clearMock();
    out.noAsrAtAll = asrCalls().length === A0;
    out.allReleased = VC.gumLive === 0;
    out.noBrowserRecognition = VC.srInstances.length === 0;
    return out;
    """


@probe("V13_real_playback")
def _(send, ev):
    """V13：真实播放与手势解锁（不拦截音频、无 --mute-audio）。
    headless=new 先试；音频不前进时本探针会如实报告（再由有界面模式复跑一次）。"""
    out = {}
    # ① 无手势：AudioContext suspended、audio.play() 被自动播放策略拒绝
    out["noGesture"] = ev(vjs(r"""
      const AC = window.AudioContext;
      const ctx = new AC();
      const smallWav = () => { const n = 1600; const buf = new ArrayBuffer(44 + n * 2); const v = new DataView(buf);
        const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
        w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
        v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
        w(36, "data"); v.setUint32(40, n * 2, true);
        for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin(i / 10) * 12000), true);
        return new Uint8Array(buf); };
      const blobUrl = URL.createObjectURL(new Blob([smallWav()], { type: "audio/wav" }));
      const audio = new Audio(blobUrl);
      let playErr = null;
      try { await audio.play(); } catch (e) { playErr = String(e && e.name || e); }
      return { acState: ctx.state, playErr, policy: "user-gesture-required(no override in real mode)" };
    """))
    # ② 真实手势（CDP 鼠标点击 orb）→ 打开语音面板 → beep ctx resume
    import base64 as b64
    rect = ev(r"""
      (() => { const el = document.querySelector('button[aria-label="打开语音助手"]');
        const r = el?.getBoundingClientRect();
        return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()
    """)
    if rect:
        for kind in ("mousePressed", "mouseReleased"):
            send("Input.dispatchMouseEvent", {"type": kind, "x": rect["x"], "y": rect["y"], "button": "left", "clickCount": 1})
        time.sleep(2.2)
    out["afterGesture"] = ev(vjs(r"""
      await sleep(1200);
      const ctxs = window.__VC__.acCreated;
      const chime = ctxs[ctxs.length - 1];
      const stateBefore = chime ? chime.state : null;
      let stateAfterResume = null;
      try { if (chime) { await chime.resume(); await sleep(400); stateAfterResume = chime.state; } } catch (e) { stateAfterResume = "resume失败:" + String(e && e.message || e); }
      return { panel: !!document.querySelector(".voice-panel"),
        acCount: ctxs.length,
        chimeStateBefore: stateBefore, chimeStateAfterExplicitResume: stateAfterResume,
        acSampleRate: chime ? chime.sampleRate : null,
        mediaPlays: window.__VC__.playCalls.length };
    """))
    # ③ 合成 wav 真播放：currentTime 在走 + ended 触发
    out["realWavPlayback"] = ev(vjs(r"""
      const n = 16000; const buf = new ArrayBuffer(44 + n * 2); const v = new DataView(buf);
      const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
      w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
      w(36, "data"); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin(i / 8) * 11000), true);
      const url = URL.createObjectURL(new Blob([new Uint8Array(buf)], { type: "audio/wav" }));
      const a = new Audio(url);
      let ended = false; a.onended = () => { ended = true; };
      await a.play();
      const t0 = a.currentTime;
      await sleep(700);
      const t1 = a.currentTime;
      for (let i = 0; i < 40 && !ended; i++) await sleep(100);
      return { playResolved: true, t0, t1, timeAdvanced: t1 > t0, ended, duration: a.duration };
    """))
    # ④ 系统语音真实事件（headless 下 voices 可能是空集，如实报告）
    out["speechSynthesis"] = ev(vjs(r"""
      const synth = window.speechSynthesis;
      const voices = synth ? (synth.getVoices?.() ?? []) : [];
      let started = false, endedEv = false, errEv = null;
      if (synth) {
        const u = new SpeechSynthesisUtterance("真实链路测试");
        u.lang = "zh-CN"; u.rate = 1.2; u.pitch = 0.8;
        u.onstart = () => { started = true; };
        u.onend = () => { endedEv = true; };
        u.onerror = (e) => { errEv = String(e?.error ?? "error"); };
        synth.speak(u);
        for (let i = 0; i < 50 && !started && !endedEv && !errEv; i++) await sleep(100);
        for (let i = 0; i < 60 && started && !endedEv; i++) await sleep(100);
        try { synth.cancel(); } catch (e) {}
      }
      return { hasSynth: !!synth, voiceCount: voices.length, voiceNames: voices.slice(0, 3).map((v) => v.name),
        onstart: started, onend: endedEv, onerror: errEv };
    """))
    # ⑤ 页面内监听在播报期间暂停、播报结束后恢复。
    #    语音识别现在必须有 Key（走 DeepSeek），所以先种入真实 Key；有了 Key，播报优先用真实的 DeepSeek 合成。
    key = real_key()
    if key:
        ev("window.__TMP_KEY__ = " + json.dumps(key) + "; true")
        ev(vjs(PLANT_KEY_JS))
        reload_and_wait(send, ev)
    # 刷新后用真实的鼠标点击打开语音面板：音频上下文要由用户手势解锁，脚本触发的点击不算，
    # 不然页面里的合成麦克风不出声（真实使用中用户是亲手点的按钮）
    rect = ev(r"""
      (() => { const el = document.querySelector('button[aria-label="打开语音助手"]');
        const r = el?.getBoundingClientRect();
        return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()
    """)
    if rect:
        for kind in ("mousePressed", "mouseReleased"):
            send("Input.dispatchMouseEvent", {"type": kind, "x": rect["x"], "y": rect["y"], "button": "left", "clickCount": 1})
    out["resumeAfterSpeak"] = ev(vjs(r"""
      const res = {};
      VC.flags.stubAsr = true; VC.asrCalls.length = 0;
      // 不用 Chrome 的假麦克风设备（默认是提示音）：换成页面内的合成流，好按需“说话”
      navigator.mediaDevices.getUserMedia = async () => VC.fakeMic();
      await spyListener();
      window.__SHEETPI__.agentMock = async () => ({ choices: [{ message: { role: "assistant", content: "这是真实播报恢复测试的回复，编号" + Date.now() + "。" } }] });
      for (let i = 0; i < 25; i++) { await sleep(200); if (q(".voice-panel")) break; }
      res.panelOpenedByRealClick = !!q(".voice-panel");
      await sleep(1800);     // 进入播报“我在，请说”
      const btnOf = (label) => [...document.querySelectorAll(".voice-tools .voice-tool")].find((b) => b.getAttribute("aria-label") === label);
      btnOf("自动对话")?.click();
      for (let i = 0; i < 30; i++) { await sleep(150); if (VC.gumLive > 0) break; }
      res.listenerStarted = VC.gumLive === 1;
      await sleep(600);
      const sayIntoMic = async (ms) => { VC.mic.level = 0.3; await sleep(ms); VC.mic.level = 0; };
      const a0 = VC.asrCalls.length, tts0 = VC.tts || 0, sp0 = VC.speakCalls.length;
      const inp = document.querySelector(".voice-input-row input");
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(inp, "做一次播报恢复测试"); inp.dispatchEvent(new Event("input", { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      // 回复到达 → 开始播报（真实合成，或合成失败时回退系统语音）
      for (let i = 0; i < 60; i++) { await sleep(100); if ((VC.tts || 0) > tts0 || VC.speakCalls.length > sp0) break; }
      res.replied = (document.querySelector(".voice-last")?.textContent ?? "").includes("真实播报恢复测试");
      res.spoke = (VC.tts || 0) > tts0 || VC.speakCalls.length > sp0;
      res.via = (VC.tts || 0) > tts0 ? "DeepSeek 合成" : "系统语音";
      // 正在播报：这时说话不该被送去识别
      await sayIntoMic(800); await sleep(1200);
      res.pausedDuringSpeech = VC.asrCalls.length === a0;
      // 等播报结束、监听恢复
      for (let i = 0; i < 120; i++) {
        await sleep(150);
        const lg = VC.pauseLog || [];
        const dot = document.querySelector(".voice-dot");
        if (lg.length && lg[lg.length - 1].p === false && dot && !dot.classList.contains("speaking") && !dot.classList.contains("working")) break;
      }
      await sleep(600);
      // 恢复之后再说一句：能被识别
      const a1 = VC.asrCalls.length;
      await sayIntoMic(900);
      for (let i = 0; i < 40; i++) { await sleep(150); if (VC.asrCalls.length > a1) break; }
      await sleep(600);
      res.heardAfterSpeech = VC.asrCalls.length === a1 + 1;
      res.stillOneStream = VC.gumLive === 1;
      res.asrCounts = { a0, a1, final: VC.asrCalls.length, replies: VC.asrCalls.map((c) => c.reply) };
      res.timeline = [
        ...(VC.pauseLog || []).map((e) => ({ t: e.t, ev: e.started ? "启动" : e.stopped != null ? "停止" : (e.p ? "暂停" : "恢复") })),
        ...VC.asrCalls.map((c) => ({ t: c.t, ev: "识别:" + c.reply })),
      ].sort((x, y) => x.t - y.t).map((e, i, arr) => ({ ms: e.t - arr[0].t, ev: e.ev }));
      res.pauseLog = (VC.pauseLog || []).slice(-14).map((e) => e.started ? "启动" : e.stopped != null ? "停止" : (e.p ? "暂停" : "恢复"));
      btnOf("自动对话")?.click(); await sleep(400);
      res.micReleased = VC.gumLive === 0;
      delete window.__SHEETPI__.agentMock;
      return res;
    """))
    # ⑥ 音频上下文没被用户手势解锁时的补救。刷新后不做任何真实点击，用脚本打开面板和唤醒监听：
    #    这时上下文是挂起的（监听着却收不到声音）→ 用户下一次真实点击页面 → 恢复运行。
    #    真实使用里按钮都是亲手点的，走不到这里；留这条补救是给“刷新后自动回到语音模式”和桌面 WebView 的不确定策略兜底
    if key:
        reload_and_wait(send, ev)
        out["unlockOnNextGesture"] = ev(vjs(r"""
          const res = {};
          navigator.mediaDevices.getUserMedia = async () => VC.fakeMic();
          VC.flags.stubAsr = true;
          await spyListener();
          res.panelOpenedByScript = await openVoice();
          await sleep(1800);
          const acBefore = VC.acCreated.length;
          const btnOf = (label) => [...document.querySelectorAll(".voice-tools .voice-tool")].find((b) => b.getAttribute("aria-label") === label);
          btnOf("唤醒监听")?.click();
          for (let i = 0; i < 30; i++) { await sleep(150); if (VC.gumLive > 0) break; }
          await sleep(500);
          res.listenerStarted = VC.gumLive === 1;
          const created = VC.acCreated.slice(acBefore);      // 第一个是合成麦克风的“抽水”上下文，最后一个才是监听器的
          res.listenerCtxCount = created.length;
          res.stateBeforeGesture = created.map((c) => c.state);     // 预期都是 "suspended"：还没有人点过页面
          window.__PROBE_LISTENER_CTX__ = created[created.length - 1] ?? null;
          return res;
        """))
        # 真实点击页面中间（表格空白处，不碰任何按钮）
        vp = ev("({ w: window.innerWidth, h: window.innerHeight })") or {"w": 1280, "h": 800}
        for kind in ("mousePressed", "mouseReleased"):
            send("Input.dispatchMouseEvent", {"type": kind, "x": vp["w"] * 0.5, "y": vp["h"] * 0.5, "button": "left", "clickCount": 1})
        out["unlockOnNextGesture"].update(ev(vjs(r"""
          await sleep(800);
          const ctx = window.__PROBE_LISTENER_CTX__;
          const res = { stateAfterGesture: ctx ? ctx.state : null };
          const btnOf = (label) => [...document.querySelectorAll(".voice-tools .voice-tool")].find((b) => b.getAttribute("aria-label") === label);
          btnOf("唤醒监听")?.click(); await sleep(600);
          res.micReleased = VC.gumLive === 0;
          res.ctxClosedAfterStop = !!ctx && VC.acClosed.includes(ctx);
          return res;
        """)))
    return out


@probe("V14_realtime_loop")
def _(send, ev):
    """V14：合成 → 识别环回（真实 DeepSeek 接口，2026-11-30 起走实时对话路径，不再经本机网关）。
    合成一句话（结果存证据目录，之后复用不再花合成调用）→ Chrome 的假麦克风循环播放 →
    实时对话断句 → 真实识别 → 文字作为消息发进助手（模型用假的）。预算：ASR 每次 ≤3 次；合成只在缺缓存时 1 次。"""
    if not REAL:
        return {"skipped": "V14 只在 VOICE_PROBE_REAL=1 下运行"}
    key = real_key()
    if not key:
        return {"error": "缺少 audit-tools/.work/real-model.env 里的 SHEETPI_TEST_API_KEY（V14 跳过）"}
    phrase = "给表头换个样式"
    src = RESULTS_DIR / "v14-tts.wav"
    data = src.read_bytes() if src.exists() else tts_phrase(send, ev, key, phrase, "v14-tts.wav")
    info = build_mic_wav(data, E2E_DIR / "V14_realtime_loop.mic.wav", lead_s=4.0, tail_s=4.0)
    body = LIVE_BODY.replace("__ENTRY__", '"realtime"').replace("__MIN_SECONDS__", "1.6")
    out = run_live(E2E_DIR / "V14_realtime_loop.mic.wav", "V14-realtime-loop", key, body)
    out["phrase"] = phrase
    out["audio"] = info
    out["ttsSource"] = {"_reused": src.exists(), "file": src.name}
    text = out.get("heard")
    out["pass"] = {
        "实时对话启动（按钮亮、一路麦克风、无浏览器识别）": bool(out.get("listenerStarted")) and out.get("srCreated") == 0,
        "识别文字回到页面并送进助手（内容正确）": bool(text) and text.startswith(phrase),
        "页面自己的识别接口就是那几段（无多余调用）": len(out.get("asr", [])) <= 3 and all((c.get("reply") or "").startswith(phrase) for c in out.get("asr", [])),
        "关闭后麦克风释放": out.get("micReleased") is True,
    }
    return out



# ------------------------- 真实链路二：三个入口的真实识别（V15–V17，VOICE_PROBE_REAL=1） -------------------------
# 用 Chrome 自带的“把音频文件当麦克风”（--use-file-for-fake-audio-capture）播放合成出来的一句话；
# 页面里不拦截音频、不拦截识别请求：页面内断句 → 真实 DeepSeek 识别 → 文字进入助手（模型用假的，只记下发了什么）。
# 不碰真实麦克风。预算：合成 ≤ 3 次（造三句话的音频，其中一句复用 V14 的），识别 ≤ 6 次。

LIVE_STUB = r"""
(() => {
  const VC = (window.__VC__ = {
    asr: [], tts: 0, srCreated: 0, gumLive: 0, speakCalls: [], srInstances: [],
    flags: {},
    snap() { return { asr: this.asr.length, tts: this.tts, sr: this.srCreated, gum: this.gumLive }; },
  });
  // 应用不该再去构造浏览器自带的识别接口：包一层计数
  const OrigSR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (OrigSR) {
    const CountingSR = function () { VC.srCreated++; return new OrigSR(); };
    window.SpeechRecognition = CountingSR; window.webkitSpeechRecognition = CountingSR;
  }
  // fetch：原样放行，只记录识别接口的请求与返回（识别是真实调用）
  const realFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const res = await realFetch(input, init);
    try {
      if (url.includes("/v1/tools/asr")) {
        const entry = { t: Date.now(), status: res.status };
        const fd = init && init.body;
        if (fd && typeof fd.entries === "function") for (const [k, v] of fd.entries()) if (v instanceof File) entry.wavBytes = v.size;
        try { entry.reply = String((await res.clone().json()).text ?? ""); } catch (e) {}
        VC.asr.push(entry);
      } else if (url.includes("/v1/tools/tts")) { VC.tts++; }
    } catch (e) {}
    return res;
  };
  // 麦克风流计数（Chrome 的假设备在放音频文件）
  try {
    const md = navigator.mediaDevices;
    if (md && md.getUserMedia) {
      const og = md.getUserMedia.bind(md);
      VC.gumCalls = 0; VC.gumErrors = [];
      // 页面内 PCM 假麦克风：把一段 16k 单声道 16bit wav 按时间喂进 MediaStream（AudioContext 抽水，不碰音频设备）。
      // 锁屏时无头 Chrome 的 --use-fake-device-for-media-stream 拿不到音频（getUserMedia 挂起，2026-11-30 实测），
      // 真实链路就用这条路：麦克风是合成的，识别仍是真实 DeepSeek。
      VC.pcmMic = (wavB64, leadMs) => {
        const bin = atob(wavB64); const buf = new ArrayBuffer(bin.length); const u8 = new Uint8Array(buf);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        const dv = new DataView(buf); let off = 44;
        while (off + 8 <= buf.length) { const id = String.fromCharCode(...u8.slice(off, off + 4)); const sz = dv.getUint32(off + 4, true);
          if (id === "data") { off += 8; break; } off += 8 + sz + (sz & 1); }
        const n = Math.floor((buf.length - off) / 2); const pcm = new Float32Array(n);
        for (let i = 0; i < n; i++) pcm[i] = dv.getInt16(off + i * 2, true) / 32768;
        const RealAC = window.AudioContext || window.webkitAudioContext; const ctx = new RealAC();
        const dest = ctx.createMediaStreamDestination(); const sr = ctx.sampleRate; const srcRate = 16000;
        const proc = ctx.createScriptProcessor(4096, 1, 1); const lead = Math.round((leadMs || 0) / 1000 * sr);
        let pos = -lead, done = false;
        VC.pcmTicks = 0;
        proc.onaudioprocess = (e) => { VC.pcmTicks++; const out = e.outputBuffer.getChannelData(0);
          for (let i = 0; i < out.length; i++, pos++) {
            if (pos < 0) { out[i] = 0; continue; }
            const j = pos * srcRate / sr; const k = Math.floor(j); const f = j - k;
            out[i] = k + 1 < n ? pcm[k] * (1 - f) + pcm[k + 1] * f : (k < n ? pcm[k] : 0); }
          if (pos >= n * sr / srcRate + sr * 0.5) done = true; VC.pcmDone = done; };
        proc.connect(dest);
        const sink = ctx.createGain(); sink.gain.value = 0; proc.connect(sink); sink.connect(ctx.destination);
        if (ctx.state === "suspended" && ctx.resume) ctx.resume();
        const stream = dest.stream; VC.pcmCtx = ctx; VC.gumLive++;
        const pStop = MediaStreamTrack.prototype.stop;
        for (const t of stream.getTracks()) { t.stop = () => { VC.gumLive = Math.max(0, VC.gumLive - 1); try { ctx.close(); } catch (e) {} pStop.call(t); }; }
        return stream;
      };
      VC.pageMic = (wavB64, leadMs) => { navigator.mediaDevices.getUserMedia = async () => { VC.gumCalls++; return VC.pcmMic(wavB64, leadMs); }; };
      md.getUserMedia = async (c) => { VC.gumCalls++;
        let st; try { st = await og(c); } catch (e) { VC.gumErrors.push(String(e && e.name || e).slice(0, 80)); throw e; }
        VC.gumLive++;
        for (const tr of st.getTracks()) { const os = tr.stop.bind(tr); tr.stop = () => { VC.gumLive = Math.max(0, VC.gumLive - 1); os(); }; }
        return st; };
    }
  } catch (e) {}
  try {
    const s = window.speechSynthesis;
    if (s && !s.__vcWrapped) { const os = s.speak.bind(s); s.speak = function (u) { VC.speakCalls.push(String(u && u.text || "").slice(0, 120)); return os(u); }; s.__vcWrapped = true; }
  } catch (e) {}
})();
"""

# 静音模式下 play() 被置空、永远不会 ended；补一发 ended 让播报流程能走完（真实链路二的模型回复为空，不会触发播报）
PLAY_STUB = r"""
(() => { try { const op = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { const p = Promise.resolve(op.call(this));
    p.then(() => setTimeout(() => { try { this.onended && this.onended(); this.dispatchEvent(new Event("ended")); } catch (e) {} }, 60)); return p; };
} catch (e) {} })();
"""

E2E_DIR = Path(os.environ.get("VOICE_E2E_DIR") or harness.WORK / "voice-e2e")   # 假麦克风用的音频文件较大，不进证据目录


def real_key():
    """读 audit-tools/.work/real-model.env 里的 SHEETPI_TEST_API_KEY（不打印）；没有返回 None。"""
    f = HERE.parent / ".work" / "real-model.env"
    if not f.exists():
        f = Path("/Users/hz/project/xlsx/sheetpi/audit-tools/.work/real-model.env")
    if not f.exists():
        return None
    for line in f.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            if k.strip() == "SHEETPI_TEST_API_KEY" and v.strip():
                return v.strip().strip('"').strip("'")
    return None


PLANT_KEY_JS = r"""
          const key = window.__TMP_KEY__;
          localStorage.setItem("sheetpi.ai.prefs.v1", JSON.stringify({
            enabled: true, model: "deepseek-flash", permissionMode: "auto", rememberKey: false, nickname: "探针",
            replyStyle: "concise", language: "auto", showToolCalls: true, contextScope: "selection",
            allowWholeSheet: false, keepHistory: false, autoCompact: false, compactPercent: 65, summaryMaxChars: 3000,
            wakeWord: "呱呱", voiceName: "", voiceRate: 1.2, voicePitch: 0.8, ttsVoice: "tide",
            voiceSensitivity: "standard", maxToolRounds: 30, compactKeep: 10, customInstructions: "", __v: 5
          }));
          const db = await new Promise((res, rej) => { const r = indexedDB.open("sheetpi-secrets", 1);
            r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains("crypto")) r.result.createObjectStore("crypto"); };
            r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
          let ck = await new Promise((res, rej) => { const tx = db.transaction("crypto", "readonly");
            const rq = tx.objectStore("crypto").get("agent-key"); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); tx.oncomplete = () => db.close(); });
          if (!ck) {
            ck = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
            const db2 = await new Promise((res, rej) => { const r = indexedDB.open("sheetpi-secrets", 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
            await new Promise((res, rej) => { const tx = db2.transaction("crypto", "readwrite");
              tx.objectStore("crypto").put(ck, "agent-key"); tx.oncomplete = () => { db2.close(); res(); }; tx.onerror = () => rej(tx.error); });
          }
          const b64 = (bytes) => { let s = ""; bytes.forEach((b) => { s += String.fromCharCode(b); }); return btoa(s); };
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const buf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, ck, new TextEncoder().encode(key));
          localStorage.setItem("sheetpi.agent.key.v1", JSON.stringify({ v: 1, iv: b64(iv), data: b64(new Uint8Array(buf)), savedAt: Date.now() }));
          return true;
"""

def tts_phrase(send, ev, key, phrase, save_name):
    """用项目自己的 deepseekTTS 合成一句话（真实接口，1 次）；WAV 存证据目录，返回字节。"""
    ev("window.__TMP_KEY__ = " + json.dumps(key) + "; true")
    out = ev(vjs(r"""
      const m = await import("/src/agent.ts");
      const blob = await m.deepseekTTS({ apiKey: window.__TMP_KEY__, text: window.__PHRASE__, voice: "stella" });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = "";
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      return btoa(s);
    """).replace("window.__PHRASE__", json.dumps(phrase)))
    data = base64.b64decode(out)
    (RESULTS_DIR / save_name).write_bytes(data)
    return data


def build_mic_wav(tts_wav, out_path, lead_s=0.6, tail_s=3.6):
    """把合成接口返回的 WAV（流式头，长度字段是占位符）整理成 Chrome 假麦克风能播的 48k 立体声 16 位 WAV。
    前后加静音：循环播放时每一轮是“静音 → 一句话 → 静音”。"""
    import struct
    if tts_wav[:4] != b"RIFF" or tts_wav[8:12] != b"WAVE":
        raise RuntimeError("TTS 返回的不是 WAV")
    ch = struct.unpack("<H", tts_wav[22:24])[0]
    sr = struct.unpack("<I", tts_wav[24:28])[0]
    raw = tts_wav[44:]
    nframes = len(raw) // (2 * ch)
    samples = struct.unpack(f"<{nframes*ch}h", raw[:nframes*2*ch])
    if ch > 1:
        samples = [sum(samples[i*ch:(i+1)*ch]) // ch for i in range(nframes)]
    ratio = sr / 48000
    out_len = int(nframes / ratio)
    lead, tail = int(lead_s * 48000), int(tail_s * 48000)
    pcm = bytearray((lead + out_len + tail) * 4)
    struct.pack_into("<%dh" % lead, pcm, 0, *([0] * lead))
    for i in range(out_len):
        si = i * ratio
        i0 = int(si); i1 = min(nframes - 1, i0 + 1); frac = si - i0
        v = max(-32768, min(32767, int(samples[i0] * (1 - frac) + samples[i1] * frac)))
        struct.pack_into("<hh", pcm, (lead + i) * 4, v, v)
    struct.pack_into("<%dh" % (tail * 2), pcm, (lead + out_len) * 4, *([0] * (tail * 2)))
    hdr = b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVE" + b"fmt " + struct.pack("<IHHIIHH", 16, 1, 2, 48000, 48000 * 4, 4, 16) + b"data" + struct.pack("<I", len(pcm))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(hdr + bytes(pcm))
    return {"ttsRate": sr, "ttsChannels": ch, "phraseSeconds": round(nframes / sr, 2), "loopSeconds": round((lead + out_len + tail) / 48000, 2)}


def screen_locked() -> bool:
    """只读判断屏幕是否锁定（IOConsoleUsers[0].CGSSessionScreenIsLocked）。"""
    try:
        out = subprocess.run(["ioreg", "-n", "Root", "-d1", "-a"], capture_output=True, text=True, timeout=30).stdout
        return "CGSSessionScreenIsLocked" in out
    except Exception:
        return False


def run_live(wav_path, prefix, key, body):
    """自己的 Chrome（假麦克风播放 wav 文件）打开应用、种入真实 Key（与 S1 同样的 keystore 逻辑），执行 body。

    屏幕锁定时无头 Chrome 的假麦克风设备拿不到音频（getUserMedia 挂起，2026-11-30 实测），
    这时改用页面内的 PCM 假麦克风：wav 以 base64 注入页面，由 AudioContext 抽水喂给 MediaStream。
    麦克风是合成的，识别仍是真实 DeepSeek。显式指定：VOICE_PROBE_PAGE_MIC=1 / =0。"""
    extra = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required",
             f"--use-file-for-fake-audio-capture={wav_path}",
             # 锁屏 / 后台时 Chrome 会把页面的定时器和音频回调压慢（ScriptProcessor 几乎不出帧），这四个开关关掉它
             "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
             "--disable-backgrounding-occluded-windows", "--disable-features=IntensiveWakeUpThrottling"]
    chrome, sess = harness.launch_chrome(prefix=prefix, extra_args=extra)
    try:
        sess.send("Page.enable")
        sess.send("Page.addScriptToEvaluateOnNewDocument", {"source": harness.AUDIO_STUB})
        sess.send("Page.addScriptToEvaluateOnNewDocument", {"source": PLAY_STUB})
        sess.send("Page.addScriptToEvaluateOnNewDocument", {"source": LIVE_STUB})
        sess.send("Page.navigate", {"url": URL})
        if not wait_ready(sess):
            raise RuntimeError("页面未就绪")
        sess.ev("window.__TMP_KEY__ = " + json.dumps(key) + "; true")
        sess.ev(vjs(PLANT_KEY_JS))
        reload_and_wait(sess.send, sess.ev)
        use_page_mic = os.environ.get("VOICE_PROBE_PAGE_MIC")
        use_page_mic = screen_locked() if use_page_mic is None else use_page_mic == "1"
        if use_page_mic:
            import base64
            b64 = base64.b64encode(Path(wav_path).read_bytes()).decode("ascii")
            sess.ev("window.__MIC_WAV_B64__ = " + json.dumps(b64) + "; true")
        try:
            out = sess.ev(vjs(body))
        finally:
            pass
        if isinstance(out, dict):
            out["micSource"] = "页面内 PCM 假麦克风（锁屏）" if use_page_mic else "Chrome 假麦克风设备"
        return out
    finally:
        harness.dispose(sess)


LIVE_BODY = r"""
    const out = {};
    const sent = [];
    window.__SHEETPI__.agentMock = async (o) => { const last = (o.messages || []).filter((m) => m.role === "user").pop();
      sent.push(String(last?.content ?? "").split("\n\n")[0].trim());
      return { choices: [{ message: { role: "assistant", content: "" } }] }; };
    // 回复留空。注意：应用会把空回复显示成“（无文字回复）”，语音模式下照样念出来（多 1 次合成调用）。
    // 这是桩造成的；真实回复每次只合成 1 次（2026-11-26 用桩逐次记录合成请求核对过）
    if (window.__MIC_WAV_B64__) VC.pageMic(window.__MIC_WAV_B64__, window.__MIC_LEAD_MS__ ?? 0);
    out.panelOpened = await openVoice();
    await sleep(1500);
    await sleep(1200);   // 让“我在，请说”的进入播报结束
    const entry = __ENTRY__;      // 'auto' | 'wake' | 'mic' | 'realtime'
    const label = entry === "auto" ? "自动对话" : entry === "wake" ? "唤醒监听" : entry === "realtime" ? "实时对话" : "";
    const clickEntry = () => { if (entry === "mic") q(".voice-mic")?.click(); else toolBtn(label)?.click(); };
    out._tools = [...document.querySelectorAll(".voice-tools .voice-tool")].map((b) => ({ l: b.getAttribute("aria-label"), on: b.getAttribute("aria-pressed"), dis: b.disabled }));
    out._btnFound = !!(entry === "mic" ? q(".voice-mic") : toolBtn(label));
    clickEntry();
    for (let i = 0; i < 40; i++) { await sleep(150); if (VC.gumLive > 0) break; }
    out.listenerStarted = VC.gumLive === 1;
    out._pcm = { ctxState: VC.pcmCtx ? VC.pcmCtx.state : null, done: VC.pcmDone ?? null, sampleRate: VC.pcmCtx ? VC.pcmCtx.sampleRate : null, ticks: VC.pcmTicks ?? null };
    out._diag = { gumLive: VC.gumLive, gumCalls: VC.gumCalls ?? null, gumErrors: VC.gumErrors ?? null,       btnOn: entry === "mic" ? null : toolBtn(label)?.getAttribute("aria-pressed"), tip: q(".voice-hint, .voice-tip, .voice-status")?.textContent?.slice(0, 120) ?? null,
      last: q(".voice-last")?.textContent?.slice(0, 80) ?? null, vis: document.visibilityState };
    const asr = () => VC.asr;
    const startedAt = Date.now();
    // 假麦克风在循环播放“静音 → 一句话 → 静音”。监听可能在一句话说到一半时才开始，
    // 所以等到一条“完整”的识别结果：音频不短于这句话本身的长度
    let full = null;
    while (Date.now() - startedAt < 30000) {
      await sleep(300);
      full = asr().filter((c) => c.reply && c.wavBytes >= 44 + __MIN_SECONDS__ * 32000).pop() ?? null;
      if (full) break;
    }
    const leaveOn = entry === "mic";     // 麦克风按钮听到一句就自己停了
    if (!leaveOn) { if (entry === "mic") q(".voice-mic")?.click(); else toolBtn(label)?.click(); }
    await sleep(1200);
    out.asr = asr().map((c) => ({ reply: c.reply ?? null, status: c.status, seconds: c.wavBytes ? Math.round((c.wavBytes - 44) / 32000 * 100) / 100 : null }));
    out.heard = full?.reply ?? null;
    out.heardSeconds = full ? Math.round((full.wavBytes - 44) / 32000 * 100) / 100 : null;
    out.msToHeard = full ? full.t - startedAt : null;
    out.sent = sent;
    out.micReleased = VC.gumLive === 0;
    out.srCreated = VC.srCreated;       // 应用构造浏览器识别接口的次数，应为 0
    out.ttsCalls = VC.tts;
    delete window.__SHEETPI__.agentMock;
    if (q(".voice-panel")) await closeVoice();
    return out;
"""


def _live_entry(name, phrase, entry, min_seconds, tts_name, reuse_v14=False, lead_s=0.6, tail_s=3.6):
    @probe(name)
    def _(send, ev):
        """真实链路：假麦克风播放合成语音 → 页面内断句 → 真实 DeepSeek 识别 → 文字进入助手。"""
        if not REAL:
            return {"skipped": f"{name} 只在 VOICE_PROBE_REAL=1 下运行"}
        key = real_key()
        if not key:
            return {"error": "缺少 audit-tools/.work/real-model.env 里的 SHEETPI_TEST_API_KEY（跳过）"}
        # 三句话的音频合成一次就存进证据目录，之后复用（每次运行不再花合成调用）；缺了才重新合成
        src = RESULTS_DIR / ("v14-tts.wav" if reuse_v14 else tts_name)
        data = src.read_bytes() if src.exists() else tts_phrase(send, ev, key, phrase, tts_name)
        out_tts = {"_reused": src.exists(), "file": src.name}
        wav_path = E2E_DIR / f"{name}.mic.wav"
        info = build_mic_wav(data, wav_path, lead_s=lead_s, tail_s=tail_s)
        body = LIVE_BODY.replace("__ENTRY__", json.dumps(entry)).replace("__MIN_SECONDS__", str(min_seconds))
        out = run_live(wav_path, name, key, body)
        out["phrase"] = phrase
        out["audio"] = info
        out["ttsSource"] = out_tts
        return out
    return _


_live_entry("V15_auto_real_asr", "给表头换个样式", "auto", 1.6, "v15-auto-tts.wav", reuse_v14=True)
_live_entry("V16_wake_real_asr", "呱呱，描述统计当前表", "wake", 2.2, "v16-wake-tts.wav")
# 麦克风按钮是“听一句”：音频里多留静音，免得按钮恰好在一句话说到一半时按下（只听到半句）
_live_entry("V17_mic_real_asr", "帮我冻结表头", "mic", 1.6, "v17-mic-tts.wav", lead_s=4.0, tail_s=4.0)


@probe("V19_realtime_two_phrases")
def _(send, ev):
    """V19：实时对话连续听两句话（2026-11-30 起替换原来的“实时对话走真实网关进程”）。
    两句话音（“描述统计当前表”、“给表头换个颜色”，各自合成一次存证据目录，之后复用）前后接静音
    拼进同一个循环音频，Chrome 的假麦克风播放 → 实时对话先后断句 → 真实识别 → 两句话先后作为
    消息发进助手（模型用假的）→ 关闭即释放麦克风。播报与识别重叠时靠打断 / 防自听规则也能走到同一结果。
    花费：识别每次 ≤4 次；合成只在缺缓存时 2 次（进入播报与桩回复还会各有一次真实合成，见 LIVE_BODY 说明）。
    （带 send / ev 两个参数：框架据此判断本探针自己执行并返回结果，而不是返回一段页面脚本——与 V15–V17 相同）"""
    if not REAL:
        return {"skipped": "只在 VOICE_PROBE_REAL=1 下运行"}
    key = real_key()
    if not key:
        return {"error": "缺少 audit-tools/.work/real-model.env 里的 SHEETPI_TEST_API_KEY（跳过）"}
    phrases = ["描述统计当前表", "给表头换个颜色"]
    wavs = []
    for i, phrase in enumerate(phrases):
        name = f"v19-phrase{i + 1}-tts.wav"
        src = RESULTS_DIR / name
        wavs.append(src.read_bytes() if src.exists() else tts_phrase(send, ev, key, phrase, name))
    # 两句话拼进一段 48k 立体声循环音频：静音 → 句1 → 静音(3.2s) → 句2 → 静音(3.2s)
    import struct
    def wav_pcm16(data):
        if data[:4] != b"RIFF" or data[8:12] != b"WAVE":
            raise RuntimeError("TTS 返回的不是 WAV")
        ch = struct.unpack("<H", data[22:24])[0]
        sr = struct.unpack("<I", data[24:28])[0]
        raw = data[44:]
        nframes = len(raw) // (2 * ch)
        samples = struct.unpack(f"<{nframes*ch}h", raw[:nframes * 2 * ch])
        if ch > 1:
            samples = [sum(samples[i * ch:(i + 1) * ch]) // ch for i in range(nframes)]
        return samples, sr
    gap_s = 3.2
    pcm_parts, total = [], 0
    for idx, w in enumerate(wavs):
        samples, sr = wav_pcm16(w)
        ratio = sr / 48000
        out_len = int(len(samples) / ratio)
        resampled = []
        for i in range(out_len):
            si = i * ratio
            i0 = int(si); i1 = min(len(samples) - 1, i0 + 1); frac = si - i0
            resampled.append(max(-32768, min(32767, int(samples[i0] * (1 - frac) + samples[i1] * frac))))
        if idx == 0:
            lead = [0] * int(1.2 * 48000); total += len(lead); pcm_parts.append(lead)
        total += len(resampled); pcm_parts.append(resampled)
        gap = [0] * int(gap_s * 48000); total += len(gap); pcm_parts.append(gap)
    pcm = bytearray(total * 4)
    off = 0
    for part in pcm_parts:
        for i, v in enumerate(part):
            struct.pack_into("<hh", pcm, (off + i) * 4, v, v)
        off += len(part)
    hdr = b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVE" + b"fmt " + struct.pack("<IHHIIHH", 16, 1, 2, 48000, 48000 * 4, 4, 16) + b"data" + struct.pack("<I", len(pcm))
    wav_path = E2E_DIR / "V19_realtime_two_phrases.mic.wav"
    wav_path.parent.mkdir(parents=True, exist_ok=True)
    wav_path.write_bytes(hdr + bytes(pcm))
    info = {"loopSeconds": round(total / 48000, 2), "gapSeconds": gap_s,
            "ttsSources": [{"_reused": (RESULTS_DIR / f"v19-phrase{i + 1}-tts.wav").exists()} for i in range(2)]}
    # 两句话都要完整识别（音频 ≥1.2s 的算完整一段）；等两条消息都发出去再收摊。
    # LIVE_BODY 的等待循环遇到第一段就 break（V15–V17 的语义），这里换成自己的循环体
    body = LIVE_BODY.split("const asr = () => VC.asr;")[0].replace("__ENTRY__", '"realtime"') + r"""const asr = () => VC.asr;
    const startedAt = Date.now();
    while (sent.length < 2 && Date.now() - startedAt < 60000) await sleep(300);
    let full = asr().filter((c) => c.reply && c.wavBytes >= 44 + __MIN_SECONDS__ * 32000).pop() ?? null;
    toolBtn("实时对话")?.click();
    await sleep(1200);
    out.asr = asr().map((c) => ({ reply: c.reply ?? null, status: c.status, seconds: c.wavBytes ? Math.round((c.wavBytes - 44) / 32000 * 100) / 100 : null }));
    out.heard = full?.reply ?? null;
    out.heardSeconds = full ? Math.round((full.wavBytes - 44) / 32000 * 100) / 100 : null;
    out.msToHeard = full ? full.t - startedAt : null;
    out.sent = sent;
    out.micReleased = VC.gumLive === 0;
    out.srCreated = VC.srCreated;       // 应用构造浏览器识别接口的次数，应为 0
    out.ttsCalls = VC.tts;
    delete window.__SHEETPI__.agentMock;
    if (q(".voice-panel")) await closeVoice();
    return out;
""".replace("__MIN_SECONDS__", "1.2")
    out = run_live(wav_path, "V19-realtime-two-", key, body)
    out["phrases"] = phrases
    out["audio"] = info
    sentTexts = out.get("sent") or []
    out["pass"] = {
        "实时对话启动（按钮亮、一路麦克风、无浏览器识别）": bool(out.get("listenerStarted")) and out.get("srCreated") == 0,
        "两句话先后识别出来": all(any((c.get("reply") or "").startswith(p) for c in out.get("asr", [])) for p in phrases),
        "两句话先后作为消息发进助手": len(sentTexts) >= 2 and sentTexts[0].startswith(phrases[0]) and sentTexts[1].startswith(phrases[1]),
        "关闭后麦克风释放": out.get("micReleased") is True,
    }
    return out


if __name__ == "__main__":
    main()
