#!/usr/bin/env python3
"""SheetX 语音助手运行验证探针（2026-11-25，独立于 e2e.py，共 16 个）。

静音与隐私（默认模式）：
    - 浏览器一律经 audit-tools/probes/harness.py 的 launch_chrome（--mute-audio）启动；
      叠加 --use-fake-device-for-media-stream --use-fake-ui-for-media-stream，
      凡是走到 getUserMedia 的测试都不碰真实麦克风。
    - 页面加载前注入 VOICE_STUB：假 SpeechRecognition（探针主动触发 onresult/onerror/onend）、
      AudioContext/节点连接记录层、fetch 拦截（/v1/tools/tts、/v1/tools/asr、/user/balance 返回
      假数据并记录请求）、speechSynthesis 记录层（不真念）、幅度可控的假麦克风流。
    - 绝不调用真实 DeepSeek 接口：Key 用假 Key（sk-voice-probe-fake…）+ fetch 拦截。
      8787 端口的 WebSocket 一律在页面里打桩，绝不触碰。

真实链路模式（V13/V14）：
    VOICE_PROBE_REAL=1 python3 voice_probe.py V13_real_playback [V14_tts_asr_loop]
    自写启动器：去掉 --mute-audio、不注入静音桩（不改 harness.py）；仍用假麦克风。
    V14 读 audit-tools/.work/real-model.env 的 SHEETX_TEST_API_KEY（不打印、不写证据）。

环境变量：
    SHEETX_URL   默认 http://localhost:5188/      PROBE_WS_TIMEOUT  默认 300
    PROBE_OUT    结果目录，默认 audit-tools/evidence/results/voice/
    VOICE_SHOT   截图目录，默认 audit-tools/evidence/screenshots/voice/
"""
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
  async function fakeMicStream(amplitude) {
    const ctx = new RealAC();
    const dest = ctx.createMediaStreamDestination();
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    let phase = 0;
    proc.onaudioprocess = (e) => {
      const out = e.outputBuffer.getChannelData(0);
      for (let i = 0; i < out.length; i++) out[i] = Math.sin(phase++ / 12) * amplitude;
    };
    proc.connect(dest);
    const sink = ctx.createGain(); sink.gain.value = 0; proc.connect(sink); sink.connect(ctx.destination);
    const stream = dest.stream;
    stream.__vcPump = ctx;
    for (const t of stream.getTracks()) {
      const os = t.stop.bind(t);
      t.stop = () => { VC.tracksStopped++; try { ctx.close(); } catch (e) {} os(); };
    }
    return stream;
  }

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
      VC.fetchCalls.push(entry); entry.status = 200;
      return new Response(JSON.stringify({ text: VC.flags.asrText != null ? VC.flags.asrText : "给表头换个样式" }),
        { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("api.deepseek.com")) {
      VC.fetchCalls.push(entry); entry.status = 200;
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "（拦截到未预期的 DeepSeek 请求）" } }] }),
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
      setTimeout(() => {
        if (VC.flags.wsFail) { this.readyState = 3; try { this.onerror && this.onerror(new Event("error")); } catch (e) {} return; }
        this.readyState = 1; try { this.onopen && this.onopen({}); } catch (e) {}
      }, 60);
    }
    send(d) {
      if (typeof d === "string") { try { this.sent.push(JSON.parse(d)); } catch (e) { this.sent.push(String(d)); } }
      else this.binary++;
    }
    close() { this.closedByClient++; this.readyState = 3; try { this.onclose && this.onclose({}); } catch (e) {} }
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
  class FakeSR {
    constructor() { this.lang = ""; this.continuous = false; this.interimResults = false;
      this.startCount = 0; this.stopCount = 0; this.abortCount = 0; this.running = false; VC.srInstances.push(this); }
    start() { this.startCount++; this.running = true; }
    stop() { this.stopCount++; if (this.running) { this.running = false; setTimeout(() => { try { this.onend && this.onend({}); } catch (e) {} }, 30); } }
    abort() { this.abortCount++; this.running = false; }
  }
  window.SpeechRecognition = FakeSR;
  window.webkitSpeechRecognition = FakeSR;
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
        only = ["V13_real_playback", "V14_tts_asr_loop"]   # 真实模式默认只跑真实链路探针
    if not REAL and not only:
        only = [n for n in PROBES if not n.startswith(("V13", "V14"))]   # 静音模式不碰真实链路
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
      autoBtnOn: toolBtn("自动对话")?.classList.contains("on") ?? false };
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
    // 关闭面板 → unmount 清理
    const srCount = snap().sr;
    const acFrom = VC.acCreated.length;
    out.closed = await closeVoice();
    await sleep(700);
    out.afterClose = {
      panelGone: !q(".voice-panel"), orbBack: !!q(".siri-orb"),
      srStopped: VC.srInstances.slice(srCount).every((r) => r.stopCount >= 1 || r.abortCount >= 1),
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
    mark();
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
    mark();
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
    """V5（审计 5.1）：语音确认。6 句话核对判定；unclear 挂起；确认/取消分别是否执行（侧栏消息流核对）。"""
    return r"""
    const out = {};
    mark();
    await openVoice();
    await sleep(1800);
    const words = ["确定", "不确定", "不可以", "好像不对", "再想想，不好说", "可以"];
    setMock(dangerMockFactory());
    const verdicts = [];
    for (const word of words) {
      await sendViaInput("帮我删除工作表");
      for (let i = 0; i < 45; i++) { await sleep(200); if (q(".voice-confirm")) break; }
      const pendingShown = !!q(".voice-confirm");
      q(".voice-mic")?.click(); await sleep(200);
      fireResult(latestSR(), word);
      await sleep(900);
      const cleared = !q(".voice-confirm");
      for (let i = 0; i < 45; i++) { await sleep(200); if (!q(".voice-confirm") && lastReply().includes("本轮结束")) break; }
      await sleep(300);
      verdicts.push({ word, pendingShown, cleared });
    }
    out.verdicts = verdicts;
    out.allHandled = verdicts.every((v) => v.pendingShown && v.cleared);
    // unclear：挂起时应保持等待，不当新指令发送
    await sendViaInput("再删一次");
    for (let i = 0; i < 45; i++) { await sleep(200); if (q(".voice-confirm")) break; }
    q(".voice-mic")?.click(); await sleep(200);
    fireResult(latestSR(), "今天中午吃什么");
    await sleep(900);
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
    clearMock();
    q('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click(); await sleep(350);
    return out;
    """


@probe("V6_wake_word")
def _(send, ev):
    """V6：唤醒词。非唤醒句不触发；默认词触发；致命错误停止不重启；重启退避 ~800ms；改词后新词生效。"""
    out = {}
    out["part1"] = ev(vjs(r"""
      const out = {};
      mark();
      setMock(mockReply("已收到唤醒指令。"));
      await openVoice();
      await sleep(1700);
      toolBtn("唤醒监听")?.click(); await sleep(450);
      out.wakeOn = toolBtn("唤醒监听")?.classList.contains("on") ?? false;
      let rec = latestSR();
      out.srProps = { lang: rec?.lang, continuous: rec?.continuous, interim: rec?.interimResults };
      // ① 不含唤醒词
      const r0 = lastReply();
      fireResult(rec, "今天天气不错适合出去走走", true);
      await sleep(800);
      out.noWakeNoSend = lastReply() === r0;
      // ② 默认唤醒词触发
      fireResult(rec, "呱呱，帮我冻结表头", true);
      for (let i = 0; i < 35; i++) { await sleep(200); if (lastReply().includes("已收到唤醒指令")) break; }
      out.wakeSend = lastReply().includes("已收到唤醒指令");
      // ③ 致命错误 → 停止 + 提示
      const startsBeforeErr = rec.startCount;
      rec.onerror && rec.onerror({ error: "not-allowed" });
      await sleep(700);
      out.fatalStop = { wakeOff: !(toolBtn("唤醒监听")?.classList.contains("on") ?? true),
        tipOk: tipsText().includes("not-allowed"), tip: tipsText().slice(0, 90) };
      rec.onend && rec.onend({});
      await sleep(1300);
      out.noRestartAfterFatal = rec.startCount === startsBeforeErr;
      // ④ 重启退避 ~800ms
      toolBtn("唤醒监听")?.click(); await sleep(350);
      rec = latestSR();
      const s0 = rec.startCount;
      rec.onend && rec.onend({});
      await sleep(500);
      const at500 = rec.startCount;
      await sleep(700);
      const at1200 = rec.startCount;
      out.backoff = { at500, at1200, noRestartBefore800: at500 === s0, restartedAfter: at1200 === s0 + 1 };
      await closeVoice();
      clearMock();
      // ⑤ 改唤醒词 → 刷新
      const prefs = JSON.parse(localStorage.getItem("sheetx.ai.prefs.v1") || "{}");
      prefs.wakeWord = "哇哇";
      localStorage.setItem("sheetx.ai.prefs.v1", JSON.stringify(prefs));
      return out;
    """))
    reload_and_wait(send, ev)
    out["part2"] = ev(vjs(r"""
      const out = {};
      await sleep(700);
      setMock(mockReply("新唤醒词生效。"));
      await openVoice();
      await sleep(1700);
      toolBtn("唤醒监听")?.click(); await sleep(450);
      const rec = latestSR();
      fireResult(rec, "呱呱，帮我冻结表头", true);
      await sleep(800);
      out.oldWordNoSend = !lastReply().includes("新唤醒词生效");
      fireResult(rec, "哇哇，帮我冻结表头", true);
      for (let i = 0; i < 35; i++) { await sleep(200); if (lastReply().includes("新唤醒词生效")) break; }
      out.newWordSend = lastReply().includes("新唤醒词生效");
      const prefs = JSON.parse(localStorage.getItem("sheetx.ai.prefs.v1") || "{}");
      prefs.wakeWord = "呱呱";
      localStorage.setItem("sheetx.ai.prefs.v1", JSON.stringify(prefs));
      clearMock();
      await closeVoice();
      return out;
    """))
    return out


@probe("V7_auto_dialog")
def _():
    """V7：自动对话。final 才发送；关闭即停。TTS 暂停上传在 V9；O3 过滤复测也跑本探针。"""
    return r"""
    const out = {};
    mark();
    const sr0 = VC.srInstances.length;
    const sent = [];
    let n = 0;
    setMock(async (o) => { const last = (o.messages || []).filter((m) => m.role === "user").pop();
      sent.push(typeof last?.content === "string" ? last.content.slice(0, 30) : JSON.stringify(last?.content ?? "")?.slice(0, 30));
      n += 1;
      return { choices: [{ message: { role: "assistant", content: `自动回复${n}：内容各不相同-${n}` } }] };
    });
    await openVoice();
    await sleep(1700);
    toolBtn("自动对话")?.click(); await sleep(450);
    out.autoOn = toolBtn("自动对话")?.classList.contains("on") ?? false;
    const rec = latestSR();
    out.srContinuous = rec?.continuous ?? null;
    fireResult(rec, "帮我", false);
    await sleep(600);
    out.interimNotSent = sent.length === 0;
    fireResult(rec, "帮我冻结表头", true);
    for (let i = 0; i < 35; i++) { await sleep(200); if (sent.length) break; }
    out.finalSent = sent.length >= 1;
    out.sentText = sent[0] ?? null;
    await sleep(2500);   // 等回复播报结束后的 resumeAuto/退避窗口过去
    // 每条回复播报结束会“先停掉旧实例、再建一个新实例”（startAutoListen 的做法），所以这一轮里实例数会增长；
    // 真正要检查的是没有泄漏：除最新的那个外，建过的实例都停过；任何时刻最多只有一个在监听
    const createdDuringAuto = VC.srInstances.slice(sr0);
    out.srInstancesDuringAuto = createdDuringAuto.length;
    out.replacedInstancesStopped = createdDuringAuto.slice(0, -1).every((r) => r.stopCount >= 1 || r.abortCount >= 1);
    out.liveListeners = createdDuringAuto.filter((r) => r.running).length;
    const recNow = latestSR();
    toolBtn("自动对话")?.click(); await sleep(400);
    out.autoOff = !(toolBtn("自动对话")?.classList.contains("on") ?? true);
    const recAfter = latestSR();
    out.srCounts = { id: recNow?.__id ?? null, startCount: recNow?.startCount ?? null, stopCount: recNow?.stopCount ?? null };
    out.stopCalledOnOff = recNow ? recNow.stopCount >= 1 : null;
    // 关闭后退避窗口内不应再重启
    await sleep(1300);
    out.noRestartAfterOff = recNow ? recNow.startCount === out.srCounts.startCount : null;
    // 现实中 stop() 之后识别器不会再吐结果；这里补发一个“迟到事件”看应用兜底行为（记录用）
    const beforeLate = sent.length;
    fireResult(recNow, "再说一句不该发的", true);
    await sleep(800);
    out.lateEventSent = sent.length > beforeLate;   // true=迟到事件仍被处理（假识别才能构造，真实不会发生）
    out.sentCountFinal = sent.length;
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
    out.fallback = { spoke: !!fb, rateOk: fb?.rate === 1.2, pitchOk: fb?.pitch === 0.8, langOk: fb?.lang === "zh-CN",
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
    # ⑤ 播报结束后识别恢复：自动对话 on + 假模型回复（无 Key → 走系统语音真实播报）→ onend 后 SR 重启
    out["resumeAfterSpeak"] = ev(vjs(r"""
      const res = {};
      const panel = document.querySelector(".voice-panel");
      if (!panel) return { skipped: "面板未开" };
      window.__SHEETX__.agentMock = async () => ({ choices: [{ message: { role: "assistant", content: "真实回退播报测试完成。" } }] });
      const btn = [...document.querySelectorAll(".voice-tools .voice-tool")].find((b) => b.getAttribute("aria-label") === "自动对话");
      btn?.click(); await sleep(400);
      const srCount0 = window.__VC__.srInstances.length;
      const rec = window.__VC__.srInstances[window.__VC__.srInstances.length - 1];
      const speakBefore = window.__VC__.speakCalls.length;
      const inp = document.querySelector(".voice-input-row input");
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(inp, "回退播报测试"); inp.dispatchEvent(new Event("input", { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      for (let i = 0; i < 40; i++) { await sleep(250); if (window.__VC__.speakCalls.length > speakBefore) break; }
      res.replied = (document.querySelector(".voice-last")?.textContent ?? "").includes("真实回退播报测试");
      res.spoke = window.__VC__.speakCalls.length > speakBefore;
      // 等真实系统语音念完（婷婷，约 1–2s）→ onend → resumeAuto → 350ms → 重启（旧实例被停、替换为新实例）
      for (let i = 0; i < 20; i++) {
        await sleep(250);
        const latest = window.__VC__.srInstances[window.__VC__.srInstances.length - 1];
        if (window.__VC__.srInstances.length > srCount0 || (latest && latest !== rec && latest.startCount >= 1)) break;
      }
      res.oldInstanceStopped = (rec?.stopCount ?? 0) >= 1;
      res.newInstanceLive = window.__VC__.srInstances.length > srCount0
        && (window.__VC__.srInstances[window.__VC__.srInstances.length - 1]?.startCount ?? 0) >= 1;
      res.restarted = res.oldInstanceStopped && res.newInstanceLive;
      const stop = [...document.querySelectorAll(".voice-tools .voice-tool")].find((b) => b.getAttribute("aria-label") === "自动对话");
      stop?.click(); await sleep(300);
      delete window.__SHEETX__.agentMock;
      return res;
    """))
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


if __name__ == "__main__":
    main()
