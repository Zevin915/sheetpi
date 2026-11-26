#!/usr/bin/env python3
"""SheetX 语音助手运行验证探针（2026-11-25 起，独立于 e2e.py）。

静音与隐私（默认模式，15 项）：
    - 浏览器一律经 audit-tools/probes/harness.py 的 launch_chrome（--mute-audio）启动；
      叠加 --use-fake-device-for-media-stream --use-fake-ui-for-media-stream，
      凡是走到 getUserMedia 的测试都不碰真实麦克风。
    - 页面加载前注入 VOICE_STUB：假麦克风流（可按脚本“说话”：VC.say / VC.quiet）、
      AudioContext/节点连接记录层、fetch 拦截（/v1/tools/tts、/v1/tools/asr、/user/balance 返回
      假数据并记录请求；识别结果按 VC.asrQueue 依次返回）、speechSynthesis 记录层（不真念）、
      能扣住授权请求和网关连接的开关（VC.gumHoldOn / VC.wsHoldOn，V18 用）。
    - 还留着一份假的 SpeechRecognition 构造器，只用来断言“页面从头到尾没有构造过它”
      （各探针的 noBrowserRecognition）：2026-11-26 起识别全部走 DeepSeek。
    - 绝不调用真实 DeepSeek 接口：Key 用假 Key（sk-voice-probe-fake…）+ fetch 拦截。
      8787 端口的 WebSocket 一律在页面里打桩，绝不触碰。
    - 清单：V10_e2e8（端到端里的语音用例）、S1_plant_key（种假 Key）、V1 进出面板、V2 异常提示、
      V3/V3b 录音识别与 120 秒上限、V4 提示音上下文、V5 语音确认、V6 唤醒词、V7 自动对话、
      V8 播报、V9 网关前端、V11 状态灯、V12 主题对比度、V18 等麦克风授权期间被取消。

真实链路模式（V13–V17、V19，会出声、会花额度）：
    VOICE_PROBE_REAL=1 python3 voice_probe.py            # 默认跑 V13–V17、V19
    自写启动器：去掉 --mute-audio、不注入静音桩（不改 harness.py）；仍不碰真实麦克风——
    输入是 DeepSeek 合成的话音（V15–V17）或页面内的合成流（V13）。
    Key 读 audit-tools/.work/real-model.env 的 SHEETX_TEST_API_KEY（不打印、不写证据）。
    V13 真实播放与手势解锁（含“音频上下文没解锁时下一次点击恢复”）、V14 合成→识别环回（经本机网关）、
    V15 自动对话 / V16 唤醒监听 / V17 麦克风按钮 的真实识别、V19 实时对话走真实网关进程（临时端口，不占 8787）。"""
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
from harness import probe  # noqa: E402

URL = os.environ.get("SHEETX_URL", "http://localhost:5188/")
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
    // 假麦克风的输出控制：scripted=false 时是连续单音（录音识别的用例用）；VC.say() 会切到按脚本发声
    mic: { scripted: false, level: 0 }, gumLive: 0,
    // 模拟“授权弹窗还挂着 / 网关迟迟连不上”：gumHoldOn / wsHoldOn 打开时把请求扣住，等探针放行
    gumHoldOn: false, gumHeld: 0, gumPending: [], wsHoldOn: false, wsPending: [],
    gumRelease(n = 1) { for (let i = 0; i < n && this.gumPending.length; i++) this.gumPending.shift().res(); },
    wsRelease(n = 1) { for (let i = 0; i < n && this.wsPending.length; i++) this.wsPending.shift()(); },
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

  // ---- 媒体播放：harness 已把 play 换成 resolve；补一发 onended 让 TTS 路径能走完 ----
  try {
    const op = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      const p = Promise.resolve(op.call(this));
      p.then(() => setTimeout(() => { try { this.onended && this.onended(); this.dispatchEvent(new Event("ended")); } catch (e) {} }, 40));
      return p;
    };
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
      // flags.chatJson：让“列出唤醒词同音写法”这类小请求按脚本返回（给一个 JS 数组或字符串）
      const content = VC.flags.chatJson != null ? (typeof VC.flags.chatJson === "string" ? VC.flags.chatJson : JSON.stringify(VC.flags.chatJson))
        : "（拦截到未预期的 DeepSeek 请求）";
      try { entry.chatBody = JSON.parse(init && init.body || "null"); } catch (e) {}
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return realFetch(input, init);
  };

  // ---- WebSocket：8787 一律打桩（绝不触碰真实 8787）；其它 URL（Vite HMR）走真构造器 ----
  const RealWS = window.WebSocket;
  class FakeWS {
    constructor(url) {
      this.url = String(url); this.readyState = 0; this.sent = []; this.binary = 0; this.closedByClient = 0;
      this.onopen = null; this.onmessage = null; this.onerror = null; this.onclose = null;
      VC.wsCreated.push(this);
      const open = () => {
        if (this.readyState !== 0) return;   // 等待期间已经被关掉了
        if (VC.flags.wsFail) { this.readyState = 3; try { this.onerror && this.onerror(new Event("error")); } catch (e) {} return; }
        this.readyState = 1; try { this.onopen && this.onopen({}); } catch (e) {}
      };
      // 模拟网关迟迟连不上：等探针放行（VC.wsRelease()）
      if (VC.wsHoldOn) VC.wsPending.push(open); else setTimeout(open, 60);
    }
    send(d) {
      if (typeof d === "string") { try { this.sent.push(JSON.parse(d)); } catch (e) { this.sent.push(String(d)); } }
      else this.binary++;
    }
    close() {
      // 与真实的 WebSocket 一致：还在连接时就关，先触发 onerror 再触发 onclose
      const wasConnecting = this.readyState === 0;
      this.closedByClient++; this.readyState = 3;
      if (wasConnecting) { try { this.onerror && this.onerror(new Event("error")); } catch (e) {} }
      try { this.onclose && this.onclose({}); } catch (e) {}
    }
  }
  window.WebSocket = function (url, protos) {
    const u = String(url);
    if (u.includes("127.0.0.1:8787")) return new FakeWS(u);
    return new RealWS(u, protos);
  };
  window.WebSocket.OPEN = 1;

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
const latestSR = () => VC.srInstances[VC.srInstances.length - 1];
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
const fireResult = (rec, text, final = true) => rec && rec.onresult && rec.onresult({
  resultIndex: 0, length: 1,
  results: { 0: { 0: { transcript: text }, isFinal: final, length: 1 }, length: 1 },
});
const setMock = (fn) => { window.__SHEETX__.agentMock = fn; };
const clearMock = () => { delete window.__SHEETX__.agentMock; };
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
    profile = tempfile.mkdtemp(prefix=f"sheetx-{prefix}-")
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
        only = ["V13_real_playback", "V14_tts_asr_loop", "V15_auto_real_asr", "V16_wake_real_asr", "V17_mic_real_asr", "V19_realtime_real_gateway"]   # 真实模式默认只跑真实链路探针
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


# ---------------------------------------------------------------------------
# 探针（静音模式 14 个 + 真实模式 2 个）
# ---------------------------------------------------------------------------

@probe("V10_e2e8")
def _():
    """V10：e2e.py 里从未执行过的 9 个语音用例（15.7d21/d23/d25/d26/d27/d28/d29/d30/d33），
    断言搬进静音探针。在种 Key 之前跑（d23/d30 需要“无 Key”状态）。"""
    return r"""
    const out = {};
    out.ready = typeof S === "object" && !!S.api && !localStorage.getItem("sheetx.agent.key.v1");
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
      localStorage.setItem("sheetx.ai.prefs.v1", JSON.stringify({
        enabled: true, model: "deepseek-flash", permissionMode: "auto", rememberKey: false, nickname: "探针",
        replyStyle: "concise", language: "auto", showToolCalls: true, contextScope: "selection",
        allowWholeSheet: false, keepHistory: false, autoCompact: false, compactPercent: 65, summaryMaxChars: 3000,
        wakeWord: "呱呱", voiceName: "", voiceRate: 1.2, voicePitch: 0.8, ttsVoice: "tide",
        voiceSensitivity: "standard", maxToolRounds: 30, compactKeep: 10, customInstructions: "", __v: 5
      }));
      const db = await new Promise((res, rej) => { const r = indexedDB.open("sheetx-secrets", 1);
        r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains("crypto")) r.result.createObjectStore("crypto"); };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      let ck = await new Promise((res, rej) => { const tx = db.transaction("crypto", "readonly");
        const rq = tx.objectStore("crypto").get("agent-key");
        rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); tx.oncomplete = () => db.close(); });
      if (!ck) {
        ck = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        const db2 = await new Promise((res, rej) => { const r = indexedDB.open("sheetx-secrets", 1);
          r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        await new Promise((res, rej) => { const tx = db2.transaction("crypto", "readwrite");
          tx.objectStore("crypto").put(ck, "agent-key"); tx.oncomplete = () => { db2.close(); res(); }; tx.onerror = () => rej(tx.error); });
      }
      const b64 = (bytes) => { let s = ""; bytes.forEach((b) => { s += String.fromCharCode(b); }); return btoa(s); };
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const buf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, ck, new TextEncoder().encode("sk-voice-probe-fake-000000000000"));
      localStorage.setItem("sheetx.agent.key.v1", JSON.stringify({ v: 1, iv: b64(iv), data: b64(new Uint8Array(buf)), savedAt: Date.now() }));
      localStorage.setItem("sheetx.voice.token", "test-token-123");
      return true;
    """))
    reload_and_wait(send, ev)
    return ev(vjs(r"""
      q('button[aria-label="打开智能侧边栏"]')?.click(); await sleep(400);
      const emptyConnect = !!q(".agent-empty-connect");
      q('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click(); await sleep(300);
      return { keyPlanted: !!localStorage.getItem("sheetx.agent.key.v1"), emptyConnectGone: !emptyConnect };
    """))


@probe("V1_panel_enter_exit")
def _():
    """V1（审计 5.2 相关）：进/出语音面板。进入不占麦克风（自动对话默认关）；
    关闭面板后识别实例停、AudioContext 关、网关 WS 关、轨道停。"""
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
      autoBtnOn: toolBtn("自动对话")?.classList.contains("on") ?? false,
      noBrowserRecognition: VC.srInstances.length === 0 };
    // 打开实时对话（假 WS + 假流）
    toolBtn("实时对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (toolBtn("实时对话")?.classList.contains("on")) break; }
    out.realtimeOn = toolBtn("实时对话")?.classList.contains("on") ?? false;
    await sleep(900);
    const ws = VC.wsCreated[VC.wsCreated.length - 1];
    out.wsUrl = ws?.url;
    out.wsUrlHasToken = (ws?.url ?? "").includes("token=") && (ws?.url ?? "").includes("test-token-123");
    out.configMsg = ws?.sent?.find((s) => s.type === "config") ?? null;
    out.wsBinaryFlowing = (ws?.binary ?? 0) > 0;
    // 同时打开自动对话（页面内监听 + DeepSeek 识别），再关闭面板 → unmount 清理
    VC.quiet();
    toolBtn("自动对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(150); if (toolBtn("自动对话")?.classList.contains("on") && VC.gumLive >= 2) break; }
    out.autoOpenedBeforeClose = VC.gumLive >= 2;
    const srCount = snap().sr;
    const acFrom = VC.acCreated.length;
    out.closed = await closeVoice();
    await sleep(700);
    out.afterClose = {
      panelGone: !q(".voice-panel"), orbBack: !!q(".siri-orb"),
      srStopped: VC.srInstances.slice(srCount).every((r) => r.stopCount >= 1 || r.abortCount >= 1),
      allMicReleased: VC.gumLive === 0,
      acClosed: VC.acCreated.slice(acFrom).every((c) => c.__vc && VC.acClosed.includes(c.__vc.id)),
      wsClosed: ws ? ws.closedByClient >= 1 : null,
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
    out.graph = graph;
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
      const storedVariants = () => { try { return JSON.parse(localStorage.getItem("sheetx.ai.prefs.v1") || "{}").wakeVariants ?? null; } catch (e) { return null; } };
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
      out.variants = w?.list ?? null;
      out.cases = {};
      out.cases.noWake = await utter("今天天气不错适合出去走走");
      out.cases.standard = await utter("呱呱，帮我冻结表头");
      // 识别把唤醒词写错的三种情况（真实识别实测遇到过）
      out.cases.homophoneCollapsed = await utter("卦描述统计当前表");
      out.cases.collapsed = await utter("呱描述统计当前表");
      out.cases.particle = await utter("呱呱啊！描述统计当前表");
      out.cases.homophone = await utter("瓜瓜，帮我冻结表头");
      out.cases.onlyWakeWord = await utter("呱呱");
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
      const prefs = JSON.parse(localStorage.getItem("sheetx.ai.prefs.v1") || "{}");
      prefs.wakeWord = "哇哇";
      localStorage.setItem("sheetx.ai.prefs.v1", JSON.stringify(prefs));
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
      const storedVariants = () => { try { return JSON.parse(localStorage.getItem("sheetx.ai.prefs.v1") || "{}").wakeVariants ?? null; } catch (e) { return null; } };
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
      out.variants = storedVariants();
      out.oldWord = await utter("呱呱，帮我冻结表头");
      out.newWord = await utter("哇哇，帮我冻结表头");
      out.newWordHomophone = await utter("娃娃，帮我冻结表头");
      const prefs = JSON.parse(localStorage.getItem("sheetx.ai.prefs.v1") || "{}");
      prefs.wakeWord = "呱呱";
      delete prefs.wakeVariants;
      localStorage.setItem("sheetx.ai.prefs.v1", JSON.stringify(prefs));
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
    const ttsCalls = () => VC.fetchCalls.filter((c) => (c.url || "").includes("/v1/tools/tts"));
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
    out.entry = { body: entry?.body ?? null, voiceOk: entry?.body?.voice_id === "tide",
      textOk: entry?.body?.text === "我在，请说。", formatOk: entry?.body?.format === "wav",
      filterMarkdownOk: entry?.body?.filter_markdown === true };
    out.noHistorySpeak = ttsCalls().length === tts0 + 1 && VC.speakCalls.length === speak0;
    // 摘要
    await sendViaInput("给我一段长回复");
    for (let i = 0; i < 70; i++) { await sleep(250); if (ttsCalls().length >= tts0 + 2) break; }
    const replyCall = ttsCalls()[tts0 + 1] ?? null;
    const sumText = replyCall?.body?.text ?? "";
    out.summary = { len: sumText.length, firstTwoOnly: sumText.includes("第二句") && !sumText.includes("第三句"),
      lenOk: sumText.length <= 121, text: sumText.slice(0, 80) };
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


@probe("V9_gateway_fe")
def _():
    """V9 前端：网关未启动 → 4 秒内给启动命令提示；假 WS → config 含明文 Key（审计 5.4 现状）、
    PCM 上传、{type:"asr"} 进助手流程、TTS 期间暂停上传、关闭即断。服务端行为在 test-server.mjs / V14。"""
    return r"""
    const out = {};
    mark();
    const speak0 = VC.speakCalls.length;   // 增量窗口：之前的探针可能已产生过系统播报记录
    const ws0 = VC.wsCreated.length;
    const gum0 = VC.gumCalls.length;
    let mn = 0;
    setMock(async () => { mn += 1; return { choices: [{ message: { role: "assistant", content: `网关指令已执行-${mn}` } }] }; });
    VC.flags.amplitude = 0.3;
    await openVoice();
    await sleep(1700);
    // ⓪ O1：没配令牌 → 不占麦克风、不发 Key，直接提示去哪填
    try { localStorage.removeItem("sheetx.voice.token"); } catch (e) {}
    toolBtn("实时对话")?.click(); await sleep(700);
    const noTokTip = tipsText();
    out.noTokenGate = {
      tipOk: noTokTip.includes("语音网关令牌"),
      tip: noTokTip.slice(0, 190),
      noMicGrabbed: VC.gumCalls.length === gum0,
      noWs: VC.wsCreated.length === ws0,
      notStuck: !(toolBtn("实时对话")?.classList.contains("on") ?? true),
    };
    localStorage.setItem("sheetx.voice.token", "test-token-123");
    await sleep(300);
    // ① 网关没启动
    VC.flags.wsFail = true;
    const t0 = Date.now();
    toolBtn("实时对话")?.click();
    let errTip = "";
    for (let i = 0; i < 45; i++) { await sleep(250); errTip = tipsText(); if (errTip.includes("网关") && errTip.includes("server.mjs")) break; }
    out.noGateway = { waitedMs: Date.now() - t0, tip: errTip.slice(0, 150),
      tipOk: errTip.includes("node voice-gateway/server.mjs"),
      notStuck: !(toolBtn("实时对话")?.classList.contains("on") ?? true) };
    VC.flags.wsFail = false;
    await sleep(400);
    // ② 带令牌 + 假 WS 通
    toolBtn("实时对话")?.click();
    for (let i = 0; i < 25; i++) { await sleep(200); if (toolBtn("实时对话")?.classList.contains("on")) break; }
    out.realtimeOn = toolBtn("实时对话")?.classList.contains("on") ?? false;
    await sleep(1100);
    const ws = VC.wsCreated[VC.wsCreated.length - 1];
    const cfg = ws?.sent?.find((s) => s.type === "config") ?? null;
    out.wsUrlHasToken = (ws?.url ?? "").includes("token=test-token-123");
    out.config = cfg ? { type: cfg.type, model: cfg.model, sensitivity: cfg.sensitivity,
      apiKeyPlain: typeof cfg.apiKey === "string" && cfg.apiKey.length > 0 } : null;
    out.pcmFlowing = (ws?.binary ?? 0) > 0;
    // ③ asr 消息进助手流程
    ws.onmessage && ws.onmessage({ data: JSON.stringify({ type: "asr", text: "帮我冻结表头" }) });
    for (let i = 0; i < 45; i++) { await sleep(200); if (lastReply().includes("网关指令已执行-1")) break; }
    await sleep(2500);   // 等上一条回复的播报彻底结束（TTS ended → 取消暂停）
    out.asrIntoFlow = lastReply().includes("网关指令已执行-1");
    // ④ TTS 期间暂停上传：本条回复文本不同（不会被防重复播报跳过），等回退播报真正开始再对比帧数
    VC.flags.ttsFail = true;
    const bBefore = ws?.binary ?? 0;
    await sendViaInput("说一段话保持播报");
    for (let i = 0; i < 70; i++) { await sleep(250); if (VC.speakCalls.length >= speak0 + 1) break; }
    out.pauseDuringSpeak = { speakSeen: VC.speakCalls.length >= speak0 + 1,
      framesBeforeSpeak: (ws?.binary ?? 0) - bBefore };
    await sleep(400);    // 让 speak() 里的 setPaused(true) 生效
    const bin0 = ws?.binary ?? 0;
    await sleep(900);
    const binDuring = ws?.binary ?? 0;
    out.pauseDuringSpeak.framesDuringSpeak = binDuring - bin0;
    VC.fireEnd(VC.utterances.length - 1);
    await sleep(800);
    const binAfter = ws?.binary ?? 0;
    out.pauseDuringSpeak.paused = binDuring === bin0 || binAfter === binDuring;
    out.pauseDuringSpeak.resumed = binAfter > binDuring;
    VC.flags.ttsFail = false;
    // ⑤ 关闭实时
    toolBtn("实时对话")?.click(); await sleep(600);
    out.stopRealtime = { wsClosed: ws.closedByClient >= 1,
      btnOff: !(toolBtn("实时对话")?.classList.contains("on") ?? true) };
    clearMock();
    await closeVoice();
    await sleep(600);
    out.acClosedOnPanelClose = VC.acCreated.slice(-3).every((c) => VC.acClosed.includes(c.__vc.id));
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
      (() => { const ui = JSON.parse(localStorage.getItem("sheetx.ui") || "{}"); ui.theme = "dark";
        localStorage.setItem("sheetx.ui", JSON.stringify(ui)); return true; })()
    """)
    reload_and_wait(send, ev)
    out["dark"] = analyze(ev(vjs(r"""
      await sleep(700); await openVoice(); await sleep(1800);
      """ + scan_js)))
    shot("dark")
    ev(r"""
      (() => { const ui = JSON.parse(localStorage.getItem("sheetx.ui") || "{}"); ui.theme = "light";
        localStorage.setItem("sheetx.ui", JSON.stringify(ui)); return true; })()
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
    """V18：等麦克风授权 / 等网关连接的那几秒里被关掉（再点一下、关面板、切到别的模式、连点两下），
    之后不能留下占用着的麦克风，也不能冒出错误提示。五条路径：唤醒监听、麦克风按钮、自动对话、录音识别、实时对话。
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
    localStorage.setItem("sheetx.voice.token", "test-token-123");
    VC.flags.wsFail = false;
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

    // ⑤ 实时对话：授权还挂着时又点了一下（前一个客户端被后一个取代）
    {
      const s = snap0();
      toolBtn("实时对话")?.click(); await sleep(300);
      toolBtn("实时对话")?.click(); await sleep(300);
      const askedTwice = VC.gumHeld === 2;
      VC.gumRelease(); await sleep(500);
      const firstCancelled = { live: VC.gumLive, ws: VC.wsCreated.length - s.ws };
      VC.gumRelease();
      const started = await until(() => on("实时对话"));
      await sleep(500);
      const running = { live: VC.gumLive, ws: VC.wsCreated.length - s.ws };
      toolBtn("实时对话")?.click(); await sleep(600);
      out.realtimeDoubleTapWhileAsking = { askedTwice, firstCancelledNoSocket: firstCancelled.ws === 0,
        firstCancelledNoLeak: firstCancelled.live === 0,
        started, oneStream: running.live === 1, oneSocket: running.ws === 1,
        released: VC.gumLive === 0, ctxClosed: ctxsClosed(s), btnOff: !on("实时对话"), noError: noError() };
    }

    // ⑥ 实时对话：麦克风有了、网关迟迟连不上 → 切到唤醒监听 → 连接这时才有结果：不算错误
    {
      VC.gumHoldOn = false; VC.wsHoldOn = true;
      toolBtn("实时对话")?.click(); await sleep(500);
      const micHeldWaitingGateway = VC.gumLive === 1 && VC.wsPending.length === 1;
      toolBtn("唤醒监听")?.click(); await sleep(500);
      VC.wsRelease(); await sleep(900);
      const ws = VC.wsCreated[VC.wsCreated.length - 1];
      out.realtimeSwitchedWhileConnecting = { micHeldWaitingGateway,
        realtimeOff: !on("实时对话"), wakeOn: on("唤醒监听"), oneStream: VC.gumLive === 1,
        socketClosed: !!ws && ws.closedByClient >= 1, noError: noError(), tip: tipsText().slice(0, 120) };
      toolBtn("唤醒监听")?.click(); await sleep(600);
      VC.wsHoldOn = false;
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
      // 关面板：录音识别的授权还挂着，切到实时对话（网关连不上）→ 录音那路这时才被放行 → 关面板 → 连接才有结果
      await openVoice(); await sleep(1500);
      const s2 = snap0();
      toolBtn("录音识别")?.click(); await sleep(300);
      const recAsked = VC.gumHeld === 1;
      VC.gumHoldOn = false; VC.wsHoldOn = true;
      toolBtn("实时对话")?.click(); await sleep(400);
      VC.gumRelease(); await sleep(600);          // 放行录音那路：它已被实时对话取代，要自己收掉
      const recCancelled = { live: VC.gumLive, rec: recLabel(), ws: VC.wsPending.length };
      await closeVoice();
      VC.wsRelease(); await sleep(900);
      const ws = VC.wsCreated[VC.wsCreated.length - 1];
      out.panelCloseWhileAsking = { micCase, recAsked,
        recordCancelledNoLeak: recCancelled.live === 1, recordNotStarted: recCancelled.rec === "录音",
        realtimeWaitingGateway: recCancelled.ws === 1,
        released: VC.gumLive === 0, nothingBuilt: VC.acCreated.length === s2.ac, socketClosed: !!ws && ws.closedByClient >= 1 };
      VC.wsHoldOn = false;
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
      window.__SHEETX__.agentMock = async () => ({ choices: [{ message: { role: "assistant", content: "这是真实播报恢复测试的回复，编号" + Date.now() + "。" } }] });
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
      delete window.__SHEETX__.agentMock;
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


@probe("V14_tts_asr_loop")
def _(send, ev):
    """V14：合成 → 识别环回（真实 DeepSeek 接口）。预算：TTS ≤1 次、ASR ≤1 次。
    密钥经 real-model.env 读取（不打印）；识别走本机网关（测试端口）。PCM 16k 由页面导出。"""
    if not REAL:
        return {"skipped": "V14 只在 VOICE_PROBE_REAL=1 下运行"}
    env = {}
    f = HERE.parent / ".work" / "real-model.env"
    if not f.exists():
        f = Path("/Users/hz/project/xlsx/sheetx/audit-tools/.work/real-model.env")  # 原始副本里的同名文件
    if not f.exists():
        return {"error": "缺少 audit-tools/.work/real-model.env（V14 跳过）"}
    for line in f.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            if v.strip():
                env[k.strip()] = v.strip().strip('"').strip("'")
    key = env.get("SHEETX_TEST_API_KEY")
    if not key:
        return {"error": "real-model.env 里 SHEETX_TEST_API_KEY 为空（V14 跳过）"}
    phrase = "给表头换个样式"
    ev("window.__TMP_KEY__ = " + json.dumps(key) + "; window.__VC_FLAGS__.fetchReal = true; true")
    # 页面里用项目自己的 deepseekTTS 合成（真实接口，1 次）
    tts_out = ev(vjs(r"""
      const m = await import("/src/agent.ts");
      const t0 = Date.now();
      const blob = await m.deepseekTTS({ apiKey: window.__TMP_KEY__, text: "给表头换个样式", voice: "stella" });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = "";
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      return { b64: btoa(s), bytes: buf.length, ms: Date.now() - t0 };
    """))
    wav_bytes = base64.b64decode(tts_out["b64"])
    wav_path = RESULTS_DIR / "v14-tts.wav"
    wav_path.write_bytes(wav_bytes)
    # 解析 WAV → 16k/16bit/单声道 PCM（纯 Python，无第三方）。
    # DeepSeek 的 WAV 是流式头：RIFF/data 的长度字段是占位 0xFFFFFFFF，Python wave 模块解析不了，
    # 这里按标准 44 字节头手工取 fmt 与 data。
    import struct
    if wav_bytes[:4] != b"RIFF" or wav_bytes[8:12] != b"WAVE":
        return {"error": f"TTS 返回的不是 WAV（头 16 字节：{wav_bytes[:16].hex()}，共 {len(wav_bytes)} 字节）",
                "saved": str(wav_path)}
    ch = struct.unpack("<H", wav_bytes[22:24])[0]
    sr = struct.unpack("<I", wav_bytes[24:28])[0]
    bits = struct.unpack("<H", wav_bytes[34:36])[0]
    if bits != 16:
        return {"error": f"期望 16bit WAV，实际 {bits}bit", "saved": str(wav_path)}
    raw = wav_bytes[44:]
    nframes = len(raw) // (2 * ch)
    samples = struct.unpack(f"<{nframes*ch}h", raw[:nframes*2*ch])
    if ch > 1:
        samples = [sum(samples[i*ch:(i+1)*ch]) // ch for i in range(nframes)]
    ratio = sr / 16000
    out_len = max(1, int(nframes / ratio))
    pcm = bytearray(out_len * 2)
    for i in range(out_len):
        si = i * ratio
        i0 = int(si); i1 = min(nframes - 1, i0 + 1); frac = si - i0
        v = int(samples[i0] * (1 - frac) + samples[i1] * frac)
        v = max(-32768, min(32767, v))
        struct.pack_into("<h", pcm, i * 2, v)
    pcm_path = RESULTS_DIR / "v14-loopback.pcm"
    pcm_path.write_bytes(bytes(pcm))
    tts_seconds = out_len / 16000
    return {
        "tts": { "bytes": len(wav_bytes), "ms": tts_out["ms"], "sampleRate": sr, "channels": ch, "bits": bits,
                 "durationS": round(nframes / sr, 2), "pcm16kSeconds": round(tts_seconds, 2),
                 "wavSaved": str(wav_path), "pcmSaved": str(pcm_path) },
        "next": "用 voice-gateway/test-server.mjs loopback 模式把 PCM 发给本机网关（识别 1 次）",
    }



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
      md.getUserMedia = async (c) => { const st = await og(c); VC.gumLive++;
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
    """读 audit-tools/.work/real-model.env 里的 SHEETX_TEST_API_KEY（不打印）；没有返回 None。"""
    f = HERE.parent / ".work" / "real-model.env"
    if not f.exists():
        f = Path("/Users/hz/project/xlsx/sheetx/audit-tools/.work/real-model.env")
    if not f.exists():
        return None
    for line in f.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            if k.strip() == "SHEETX_TEST_API_KEY" and v.strip():
                return v.strip().strip('"').strip("'")
    return None


PLANT_KEY_JS = r"""
          const key = window.__TMP_KEY__;
          localStorage.setItem("sheetx.ai.prefs.v1", JSON.stringify({
            enabled: true, model: "deepseek-flash", permissionMode: "auto", rememberKey: false, nickname: "探针",
            replyStyle: "concise", language: "auto", showToolCalls: true, contextScope: "selection",
            allowWholeSheet: false, keepHistory: false, autoCompact: false, compactPercent: 65, summaryMaxChars: 3000,
            wakeWord: "呱呱", voiceName: "", voiceRate: 1.2, voicePitch: 0.8, ttsVoice: "tide",
            voiceSensitivity: "standard", maxToolRounds: 30, compactKeep: 10, customInstructions: "", __v: 5
          }));
          const db = await new Promise((res, rej) => { const r = indexedDB.open("sheetx-secrets", 1);
            r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains("crypto")) r.result.createObjectStore("crypto"); };
            r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
          let ck = await new Promise((res, rej) => { const tx = db.transaction("crypto", "readonly");
            const rq = tx.objectStore("crypto").get("agent-key"); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); tx.oncomplete = () => db.close(); });
          if (!ck) {
            ck = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
            const db2 = await new Promise((res, rej) => { const r = indexedDB.open("sheetx-secrets", 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
            await new Promise((res, rej) => { const tx = db2.transaction("crypto", "readwrite");
              tx.objectStore("crypto").put(ck, "agent-key"); tx.oncomplete = () => { db2.close(); res(); }; tx.onerror = () => rej(tx.error); });
          }
          const b64 = (bytes) => { let s = ""; bytes.forEach((b) => { s += String.fromCharCode(b); }); return btoa(s); };
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const buf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, ck, new TextEncoder().encode(key));
          localStorage.setItem("sheetx.agent.key.v1", JSON.stringify({ v: 1, iv: b64(iv), data: b64(new Uint8Array(buf)), savedAt: Date.now() }));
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


def run_live(wav_path, prefix, key, body):
    """自己的 Chrome（假麦克风播放 wav 文件）打开应用、种入真实 Key（与 S1 同样的 keystore 逻辑），执行 body。"""
    extra = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required",
             f"--use-file-for-fake-audio-capture={wav_path}"]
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
        return sess.ev(vjs(body))
    finally:
        harness.dispose(sess)


LIVE_BODY = r"""
    const out = {};
    const sent = [];
    window.__SHEETX__.agentMock = async (o) => { const last = (o.messages || []).filter((m) => m.role === "user").pop();
      sent.push(String(last?.content ?? "").split("\n\n")[0].trim());
      return { choices: [{ message: { role: "assistant", content: "" } }] }; };
    // 回复留空。注意：应用会把空回复显示成“（无文字回复）”，语音模式下照样念出来（多 1 次合成调用）。
    // 这是桩造成的；真实回复每次只合成 1 次（2026-11-26 用桩逐次记录合成请求核对过）
    await openVoice();
    await sleep(1500);
    await sleep(1200);   // 让“我在，请说”的进入播报结束
    const entry = __ENTRY__;      // 'auto' | 'wake' | 'mic'
    const label = entry === "auto" ? "自动对话" : entry === "wake" ? "唤醒监听" : "";
    const clickEntry = () => { if (entry === "mic") q(".voice-mic")?.click(); else toolBtn(label)?.click(); };
    clickEntry();
    for (let i = 0; i < 40; i++) { await sleep(150); if (VC.gumLive > 0) break; }
    out.listenerStarted = VC.gumLive === 1;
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
    delete window.__SHEETX__.agentMock;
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
            return {"error": "缺少 audit-tools/.work/real-model.env 里的 SHEETX_TEST_API_KEY（跳过）"}
        # 三句话的音频合成一次就存进证据目录，之后复用（每次运行不再花合成调用）；缺了才重新合成
        src = RESULTS_DIR / ("v14-tts.wav" if reuse_v14 else tts_name)
        data = src.read_bytes() if src.exists() else tts_phrase(send, ev, key, phrase, tts_name)
        out_tts = {"reused": src.exists(), "file": src.name}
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


@probe("V19_realtime_real_gateway")
def _(send, ev):
    """V19：「实时对话」在真实网关进程下的正常路径（2026-11-26 为核对实时网关客户端启动 / 停止的改动而加）。
    本机起一个带令牌的真实网关（临时端口，不占 8787），页面里把网关地址改写到这个端口；
    假麦克风播放合成的话音 → 网关断句 → 真实识别 → 文字回到页面并送进助手 → 关闭即释放麦克风和连接。
    花费：识别 1 次；合成 2 次（进入播报 + 桩回复的占位文字，见 LIVE_BODY 的说明）。
    （带 send / ev 两个参数：框架据此判断本探针自己执行并返回结果，而不是返回一段页面脚本——与 V15–V17 相同）"""
    if not REAL:
        return {"skipped": "只在 VOICE_PROBE_REAL=1 下运行"}
    key = real_key()
    if not key:
        return {"error": "缺少 audit-tools/.work/real-model.env 里的 SHEETX_TEST_API_KEY（跳过）"}
    src = HERE.parent / "evidence" / "results" / "voice" / "v14-tts.wav"      # 仓库里已有的合成结果（“给表头换个样式”），不花调用
    if not src.exists():
        return {"error": "缺少 audit-tools/evidence/results/voice/v14-tts.wav"}
    wav_path = E2E_DIR / "V19_realtime_real_gateway.mic.wav"
    info = build_mic_wav(src.read_bytes(), wav_path, lead_s=0.8, tail_s=3.4)
    sock = socket.socket(); sock.bind(("127.0.0.1", 0)); port = sock.getsockname()[1]; sock.close()
    token = "probe-token-" + str(int(time.time() * 1000))
    gw = subprocess.Popen(["node", "server.mjs", "--token", token], cwd=HERE.parent.parent / "voice-gateway",
                          env=dict(os.environ, PORT=str(port)), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(60):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=0.5).close(); break
            except OSError:
                time.sleep(0.2)
        else:
            return {"error": "网关没有在临时端口上启动"}
        body = LIVE_BODY.split("await openVoice();")[0].replace("__ENTRY__", '"mic"').replace("__MIN_SECONDS__", "1") + r"""
    // 把网关地址改写到临时端口（客户端里写死的是 8787）；其余 WebSocket 原样
    const RealWS = window.WebSocket; const socks = [];
    window.WebSocket = function (u, p) {
      const url = String(u).replace("127.0.0.1:8787", "127.0.0.1:__PORT__"); const ws = new RealWS(url, p);
      if (url.includes("127.0.0.1:__PORT__")) { const it = { ws, url, binary: 0, texts: [], inLog: [], maxEnergy: 0 }; socks.push(it); const send0 = ws.send.bind(ws);
        ws.addEventListener("message", (ev) => { const t = String(ev.data); let brief = t.slice(0, 160);
          try { const m = JSON.parse(t); brief = m.type === "asr" ? "asr:" + m.text : m.type === "error" ? "error:" + m.message : m.type; } catch (e) {}
          it.inLog.push(brief); });
        ws.send = (d) => { if (typeof d === "string") { try { it.texts.push(JSON.parse(d)); } catch (e) {} } else { it.binary++;
          // 抽查每 5 帧里的一帧：这段音频的平均幅度（和网关算能量的口径一样）
          if (it.binary % 5 === 0) { const dv = new DataView(d); const n = Math.floor(dv.byteLength / 2); let e = 0; for (let i = 0; i < n; i++) e += Math.abs(dv.getInt16(i * 2, true)); e = n ? Math.round(e / n) : 0;
            if (e > it.maxEnergy) it.maxEnergy = e; } }
          return send0(d); }; }
      return ws; };
    window.WebSocket.OPEN = RealWS.OPEN; window.WebSocket.CONNECTING = RealWS.CONNECTING; window.WebSocket.CLOSING = RealWS.CLOSING; window.WebSocket.CLOSED = RealWS.CLOSED;
    localStorage.setItem("sheetx.voice.token", "__TOKEN__");
    await openVoice();
    await sleep(2700);     // “我在，请说”的播报
    const on = () => toolBtn("实时对话")?.classList.contains("on") ?? false;
    toolBtn("实时对话")?.click();
    for (let i = 0; i < 40; i++) { await sleep(150); if (on()) break; }
    await sleep(400);
    const s0 = socks[0];
    out.started = { on: on(), oneMic: VC.gumLive === 1, oneSocket: socks.length === 1,
      urlHasToken: (s0?.url ?? "").includes("token="), socketOpen: s0?.ws.readyState === 1,
      configSent: !!s0?.texts.find((t) => t.type === "config") };   // 配置消息里有明文 Key：只记“发没发”，不输出内容
    // 等识别结果经网关回到页面并送进助手
    const t0 = Date.now();
    while (Date.now() - t0 < 40000 && sent.length === 0) await sleep(300);
    await sleep(600);
    out.heard = { text: sent[0] ?? null, msToSent: sent.length ? Date.now() - t0 : null, pcmFrames: s0?.binary ?? 0,
      pageAsrCalls: VC.asr.length };   // 识别是网关进程发起的，页面自己的识别调用应为 0
    out.gatewayReplies = s0?.inLog ?? [];            // hello / ready / asr:… 或 error:…（不含 Key）
    out.maxEnergy = s0?.maxEnergy ?? null;           // 抽查到的最大幅度：为 0 说明假麦克风是静音
    toolBtn("实时对话")?.click(); await sleep(900);
    out.stopped = { off: !on(), mic: VC.gumLive, socketState: s0?.ws.readyState };
    out.noBrowserRecognition = VC.srCreated === 0;
    out.ttsCalls = VC.tts;
    return out;
    """
        out = run_live(wav_path, "V19-realtime-", key, body.replace("__PORT__", str(port)).replace("__TOKEN__", token))
    finally:
        gw.terminate()
        try:
            gw.wait(5)
        except Exception:
            gw.kill()
    out["audio"] = info
    out["portIsNot8787"] = port != 8787
    text = (out.get("heard") or {}).get("text")
    out["pass"] = {
        "启动：按钮亮、一路麦克风、一路连接、带令牌、配置已发": all([
            out["started"]["on"], out["started"]["oneMic"], out["started"]["oneSocket"], out["started"]["urlHasToken"], out["started"]["socketOpen"], out["started"]["configSent"]]),
        "识别：网关收到人声、文字回到页面并送进助手、内容正确": (out["heard"]["pcmFrames"] > 0 and (out["maxEnergy"] or 0) > 0 and bool(text) and text.startswith("给表头换个样式")),
        "页面的识别接口没被调用（识别由网关发起）": out["heard"]["pageAsrCalls"] == 0,
        "关闭：按钮灭、麦克风释放、连接已关": out["stopped"]["off"] and out["stopped"]["mic"] == 0 and out["stopped"]["socketState"] == 3,
        "没有构造浏览器识别接口": out["noBrowserRecognition"],
        "网关用的是临时端口（没占 8787）": out["portIsNot8787"],
    }
    return out


if __name__ == "__main__":
    main()
