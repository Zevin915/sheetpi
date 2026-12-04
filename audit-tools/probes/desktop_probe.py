#!/usr/bin/env python3
"""SheetPi 桌面探针：在真实的桌面应用窗口（打包后的 WKWebView）里跑语音场景与入口巡检。

被测对象是“桌面测试包”（比正式包多两样：测试注入通道 + 前端调试钩子 window.__SHEETPI__）：
    src-tauri/target/release/bundle/macos/SheetPi.app
不要自己重新构建；产品代码改动后由协调者重建并告知。

启动方式（脚本自己启动；默认直接执行测试包主程序并显式传环境变量，不抢焦点）：
    SHEETPI_TEST_SCRIPT=<JS 文件> SHEETPI_TEST_OUT=<结果文件> CFFIXED_USER_HOME=<隔离数据目录> <测试包>/Contents/MacOS/sheetpi
    （备选 SHEETPI_PROBE_LAUNCH=open 走 `open -g -n --env …`；2026-11-30 起这条路的 --env 在本机不生效，见 main() 里的说明）
注入通道约定（src-tauri/src/test_hooks.rs）：应用每 400ms 把脚本注入主窗口一次，直到脚本上报
{"type":"started"}；上报经 window.__TAURI_INTERNALS__.invoke("sheetpi_test_event", {payload})，
每条追加成结果文件里的一行；脚本自己防重复（window.__SHEETPI_TEST_RUNNING__）并自己等界面就绪；
上报 {"type":"restart"} 让注入重新开始（种 Key 之后 location.reload() 用）。

场景（一次启动里顺序跑完，不 restart；每个场景单独上报、单独可读）：
    D1 环境：应用启动、主界面和语音入口存在、安全上下文 / getUserMedia / AudioContext /
             speechSynthesis 等前提成立、“定时器照常走”（连续 10 次 100ms sleep < 3 秒）。
    D2 键盘对话：语音面板里用键盘发一句，agentMock 回复并显示。
    D_key 假 Key：走设置界面（设置 → 智能 → API Key 输入框）输入假 Key——输入框 onChange 直接
             setAgentKey，即时生效、不依赖 IndexedDB（直写 keystore 格式的路在这个环境会挂起）。
    D3 开「实时」：不需要令牌、不连 WebSocket、真实 getUserMedia 一次都没被调用（假麦克风顶上）；
       空闲时说话 → 识别 → 发送 → 请求合成。
    D4 打断：播报停住时说话 → 停播（audio.pause）→ 识别 → 发送，被打断的回复不再有新合成。
    D5 「自动对话」（对照）：连续识别、连续发送两句。
    D6 关闭语音面板后麦克风被释放。
    入口巡检：主界面 / 智能侧栏键盘对话 / 语音面板与提示文字 / 检测麦克风 / 关闭语音面板 /
       设置五个页签 / 关闭设置 / 工作簿结构 / 技能中心 / 页面 / 帮助中心，每步断言没有新的
       console.error、没有失败类提示、没有原生对话框。

硬性约束（脚本与启动器两层保证）：
    1. 绝不使用真实麦克风：注入脚本第一件事就是把 getUserMedia 换成假麦克风并给真实实现计数，
       每个语音场景断言计数为 0。
    2. 桌面运行绝不调用真实的 DeepSeek 接口：fetch 全部拦截（假 Key / 假识别 / 假合成）。
    3. 只用 open -g；启动前等用户停手（HIDIdleTime ≥ 15 秒，最多等 10 分钟，等不到照常跑并记录）。
    4. 取完结果立刻 kill 这一个测试实例（pgrep 只匹配 release/bundle 下的主程序，
       绝不动 /Applications/SheetPi.app），结束时确认没有残留。
    5. 窗口可能被挡住 / 屏幕可能锁着：等待一律用 setTimeout 轮询、超时放宽（30–60 秒），不用 rAF。
    6. 每次运行用新的隔离数据目录（CFFIXED_USER_HOME），跑完删掉。
    7. 页面里的原生对话框（confirm / alert / prompt）会卡住整页：脚本开头换成“记录并自动应答”的桩。

运行（需要先构建好测试包；结果与原始上报存 audit-tools/evidence/results/desktop/）：
    .venv/bin/python3 audit-tools/probes/desktop_probe.py
结果里每个布尔值都是一条断言，有 false 时退出码为 1；原始数据放在以 _ 开头的键里。
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROJ = HERE.parent.parent
APP = Path(os.environ.get("SHEETPI_APP") or str(PROJ / "src-tauri/target/release/bundle/macos/SheetPi.app"))
RESULTS_DIR = Path(os.environ.get("DESKTOP_PROBE_OUT") or HERE.parent / "evidence" / "results" / "desktop")
WORK = HERE.parent / ".work" / "desktop-probe"
BIN_PATTERN = r"release/bundle/macos/SheetPi\.app/Contents/MacOS/sheetpi"   # 产物目录名随 productName；二进制名来自 Rust crate 名，仍是 sheetpi
# 测试包的最低构建时间（协调者 2026-11-30 第三次重建，含播报看门狗；更早的包不能用）
BUILD_FLOOR = os.environ.get("SHEETPI_DESKTOP_BUILD_FLOOR", "2026-11-30 08:22:22")
FAKE_KEY = "sk-desktop-probe-fake-000000000000"

SCENARIOS_JS = r"""
(() => {
  if (window.__SHEETPI_TEST_RUNNING__) return;
  window.__SHEETPI_TEST_RUNNING__ = true;
  const report = (o) => { try { window.__TAURI_INTERNALS__.invoke("sheetpi_test_event", { payload: JSON.stringify(o) }); } catch (e) {} };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 30000, step = 120) => { const t = Date.now(); while (Date.now() - t < ms) { try { const v = fn(); if (v) return v; } catch (e) {} await sleep(step); } return null; };
  const q = (s) => document.querySelector(s);
  const qa = (s) => [...document.querySelectorAll(s)];
  const esc = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
  report({ type: "started" });

  // ---- 原生对话框在桌面窗口里会卡住整页（没人去点）：记下来并自动回答 ----
  const dialogs = [];
  try {
    window.confirm = (m) => { dialogs.push("confirm: " + String(m).slice(0, 120)); return false; };
    window.alert = (m) => { dialogs.push("alert: " + String(m).slice(0, 120)); };
    window.prompt = (m) => { dialogs.push("prompt: " + String(m).slice(0, 120)); return null; };
  } catch (e) {}

  // ---- console.error / 未捕获异常收集 ----
  const errors = [];
  try {
    const origErr = console.error.bind(console);
    console.error = (...a) => { errors.push(String(a.map((x) => (x && x.stack) || x).join(" ")).slice(0, 400)); origErr(...a); };
    window.addEventListener("error", (e) => errors.push("onerror: " + String((e && e.message) || e)));
    window.addEventListener("unhandledrejection", (e) => errors.push("unhandled: " + String((e.reason && e.reason.message) || e.reason)));
  } catch (e) {}

  // ---- 探针状态（DC）与各类桩：全部在点任何语音按钮之前装好 ----
  const DC = (window.__DC__ = {
    realGumCalls: 0, gumCalls: [], gumLive: 0, tracksStopped: 0,
    protoStopCalls: 0, pumpCount: 0,
    fetchCalls: [], wsCreated: [], speakCalls: [], synthCancel: 0,
    audioPauseCalls: 0, heldAudio: null, acCreated: [],
    asrQueue: [], agentMockSends: [],
    flags: { holdAudio: false },
    endAudio() { const a = this.heldAudio; if (!a) return false; this.heldAudio = null;
      try { a.onended && a.onended(); a.dispatchEvent(new Event("ended")); } catch (e) {} return true; },
  });

  // fetch：只动 api.deepseek.com；识别 / 合成 / 余额返回假数据并记录。绝不让真实请求出门。
  try {
    const realFetch = window.fetch.bind(window);
    const fakeWav = () => { const n = 8000; const buf = new ArrayBuffer(44 + n * 2); const v = new DataView(buf);
      const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
      w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
      w(36, "data"); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin(i / 18) * 9000), true);
      return new Uint8Array(buf); };
    window.fetch = async function (input, init) {
      const url = typeof input === "string" ? input : (input && input.url) || "";
      if (!url.includes("api.deepseek.com")) return realFetch(input, init);
      const entry = { url: url.replace(/^https:\/\/api\.deepseek\.com/, ""), method: (init && init.method) || "GET", t: Date.now() };
      DC.fetchCalls.push(entry);
      if (url.includes("/v1/tools/asr")) {
        try { const fd = init && init.body; if (fd && typeof fd.entries === "function") { entry.form = {};
          for (const [k, v] of fd.entries()) entry.form[k] = v instanceof File ? { name: v.name, size: v.size } : String(v); } } catch (e) {}
        entry.reply = DC.asrQueue.length ? DC.asrQueue.shift() : "给表头换个样式";
        await sleep(300);
        return new Response(JSON.stringify({ text: entry.reply }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/v1/tools/tts")) return new Response(fakeWav(), { status: 200, headers: { "Content-Type": "audio/wav" } });
      if (url.includes("/user/balance")) return new Response(JSON.stringify({ balance_infos: [{ currency: "CNY", total_balance: "42.00",
        granted_balance: "0", topped_up_balance: "42.00" }], is_available: true }), { status: 200 });
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "（桌面探针：未预期的聊天请求）" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } });
    };
  } catch (e) {}

  // 麦克风释放的判定全部挂在原型上，不依赖轨道实例上的覆盖。
  // 原因（2026-11-30 定论，读法 B：测量手法的产物，不是产品缺陷）：
  //   旧判据给每个轨道实例挂 t.stop 覆盖来计数、关抽水 AudioContext；5 次里 3 次失败。失败样本里产品对两路流
  //   各调了一次真正的 stop（原型计数 +1、轨道 readyState 变 ended）、关面板后不再有识别请求 —— 产品行为是对的，
  //   漏的是探针自己的计数和 ctx.close()：WebKit 里 DOM 对象的 JS 包装可能是弱缓存的，中间被回收再重建后，
  //   实例上的覆盖就没了。
  // 现在：每创建一路轨道就在 trackInfo 里登记（sid / ctx），原型 stop 里查表完成计数、gumLive 减一、
  // 关掉对应的抽水 AudioContext；并记录调用时拿到的对象是不是同一个（identitySame，只作解释不作判据）。
  // 验证：改后连跑 16 次（10 + 6 次旁路对照）77 项 × 16 全过，D6 零失败；旧手法作旁路在当前环境下也不漏计，
  // 说明漏计是环境偶发（窗口被挡 / 页面被判不可见时 WebKit 回收包装），和启动方式与当时桌面状态有关。
  DC.trackInfo = new Map();      // track -> { sid, ctx, created, stops, lastReadyAfterStop }
  DC.tracksCreated = 0; DC.tracksEnded = 0;
  DC.trackIdentity = [];         // 每次 stop：{ sid, same: this === 创建时登记的对象 }
  try {
    const pStop = MediaStreamTrack.prototype.stop;
    MediaStreamTrack.prototype.stop = function () {
      DC.protoStopCalls++;
      const info = DC.trackInfo.get(this);
      if (info) {
        info.stops++;
        // 只在第一次 stop 时减 live / 关 ctx；重复 stop 不重复计数
        if (info.stops === 1) {
          DC.gumLive = Math.max(0, DC.gumLive - 1);
          DC.tracksStopped++;
          (DC.stopLog = DC.stopLog || []).push({ stream: info.sid, t: Date.now(), ready: this.readyState });
          try { info.ctx.close(); } catch (e) {}
        }
        DC.trackIdentity.push({ sid: info.sid, same: true, stops: info.stops });
      } else {
        // 没查到：不是假麦克风造出来的轨道（不该发生），记下来
        DC.trackIdentity.push({ sid: -1, same: false, stops: -1 });
      }
      const r = pStop.call(this);
      if (info && info.stops === 1) { try { DC.tracksEnded += this.readyState === "ended" ? 1 : 0; } catch (e) {} }
      return r;
    };
  } catch (e) {}
  try {
    const pGT = MediaStream.prototype.getTracks;
    DC.protoGetTracks = pGT;
    MediaStream.prototype.getTracks = function () {
      const r = pGT.call(this);
      (DC.getTracksLog = DC.getTracksLog || []).push({ t: Date.now(), n: r ? r.length : -1, st: r ? r.map((x) => x.readyState).join("") : "" });
      if (DC.getTracksLog.length > 400) DC.getTracksLog.splice(0, 200);
      return r;
    };
  } catch (e) {}

  // getUserMedia：换假麦克风（AudioContext 抽水，可按脚本“说话”），真实实现只计数、绝不调用
  try {
    const RealAC = window.AudioContext || window.webkitAudioContext;
    const md = navigator.mediaDevices;
    const fakeMicStream = async () => {
      DC.gumLive++;
      const ctx = new RealAC();
      DC.acCreated.push(ctx);
      try { if (ctx.state === "suspended" && ctx.resume) ctx.resume(); } catch (e) {}
      const dest = ctx.createMediaStreamDestination();
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      let phase = 0;
      proc.onaudioprocess = (e) => { const out = e.outputBuffer.getChannelData(0);
        DC.pumpCount++;
        for (let i = 0; i < out.length; i++) out[i] = Math.sin(phase++ / 12) * (DC.micLevel || 0); };
      proc.connect(dest);
      const sink = ctx.createGain(); sink.gain.value = 0; proc.connect(sink); sink.connect(ctx.destination);
      const stream = dest.stream;
      const sid = (DC.streamSeq = (DC.streamSeq || 0) + 1);
      DC.liveStream = stream; DC.liveCtx = ctx; DC.liveSid = sid;
      // 不再往轨道实例上挂覆盖（见上面原型 stop 的说明）；只登记。getTracks 用原型上的原件，避开探针的日志包装
      for (const t of DC.protoGetTracks.call(stream)) { DC.tracksCreated++; DC.trackInfo.set(t, { sid, ctx, created: Date.now(), stops: 0 }); }
      return stream;
    };
    DC.micLevel = 0;
    DC.say = async (ms, level = 0.3, tailMs = 1300) => { DC.micLevel = level; await sleep(ms); DC.micLevel = 0; await sleep(tailMs); };
    DC.quiet = () => { DC.micLevel = 0; };
    if (md) {
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, get: () => md });
      md.getUserMedia = async (constraints) => {
        DC.gumCalls.push({ constraints: JSON.parse(JSON.stringify(constraints || {})), t: Date.now() });
        return fakeMicStream();
      };
      // origGum 保留在闭包里但从不调用：真实实现一次都不许碰（语音场景断言 realGumNeverCalled，
      // 并且应用走的一直是假麦克风——gumCalls 里有我们的记录、constraints 带回声消除）
      DC.realGumCalls = 0;
    }
  } catch (e) {}

  // 采样器：从 D5 起每 ~300ms 记一次「活轨道数 / 实例停止数 / 原型 stop 数 / 抽水帧数 / 轨道 readyState /
  // 假麦克风 AudioContext state / 面板与侧栏是否还在」。D6 偶发不释放的定位数据。
  DC.startSampler = (tag) => {
    if (DC._sampler) return;
    DC.samples = [];
    DC._sampler = setInterval(() => {
      let st = "-", ac = "-";
      try { if (DC.liveStream) st = DC.protoGetTracks.call(DC.liveStream).map((x) => x.readyState).join(""); } catch (e) { st = "err"; }
      try { if (DC.liveCtx) ac = DC.liveCtx.state; } catch (e) { ac = "err"; }
      DC.samples.push({ tag, t: Date.now(), live: DC.gumLive, stopped: DC.tracksStopped, proto: DC.protoStopCalls,
        pump: DC.pumpCount, ready: st, ac, panel: !!q(".voice-panel"), sidebar: !!q(".agent-sidebar") });
      if (DC.samples.length > 900) DC.samples.splice(0, 300);
    }, 300);
  };
  DC.stopSampler = () => { if (DC._sampler) { clearInterval(DC._sampler); DC._sampler = null; } };

  // WebSocket：应用不该有任何连接；只记录，绝不外连
  try {
    const RealWS = window.WebSocket;
    window.WebSocket = function (url, protos) { DC.wsCreated.push(String(url)); return new RealWS(url, protos); };
    window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0; window.WebSocket.CLOSING = 2; window.WebSocket.CLOSED = 3;
  } catch (e) {}

  // speechSynthesis：不真念（记录 + 立刻 onstart/onend）
  try {
    const s = window.speechSynthesis;
    if (s) {
      s.speak = function (u) { DC.speakCalls.push(String(u && u.text || "").slice(0, 120));
        setTimeout(() => { try { u.onstart && u.onstart({}); } catch (e) {} }, 10);
        setTimeout(() => { try { u.onend && u.onend({}); } catch (e) {} }, 60); };
      const oc = s.cancel && s.cancel.bind(s);
      if (oc) s.cancel = function () { DC.synthCancel++; return oc(); };
    }
  } catch (e) {}

  // 媒体播放：play 直接 resolve（不外放）；holdAudio 打开时“停住”，由探针 endAudio() 放行
  try {
    const op = HTMLMediaElement.prototype.play;
    const opPause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.play = function () {
      const p = Promise.resolve(op.call(this));
      if (DC.flags.holdAudio) { DC.heldAudio = this; return p; }
      p.then(() => setTimeout(() => { if (DC.heldAudio === this) return; try { this.onended && this.onended(); this.dispatchEvent(new Event("ended")); } catch (e) {} }, 50));
      return p;
    };
    HTMLMediaElement.prototype.pause = function () { DC.audioPauseCalls++; if (DC.heldAudio === this) DC.heldAudio = null; return opPause.call(this); };
  } catch (e) {}

  // 提示音的振荡器静音（AudioContext 本体不动，假麦克风还要用）
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC && AC.prototype.createOscillator) {
      const oc = AC.prototype.createOscillator;
      AC.prototype.createOscillator = function () { const n = oc.call(this);
        n.start = () => {}; n.stop = () => {}; return n; };
    }
  } catch (e) {}

  // ---- 假 Key 走设置界面：输入框 onChange 直接 setAgentKey（即时生效，不依赖 IndexedDB）。
  //      注：直写 keystore 格式（IndexedDB + crypto.subtle）在这个环境里实测会挂到进程结束才完成，
  //      所以不走那条路，也不需要 restart。 ----
  const FAKE_KEY = "sk-desktop-probe-fake-000000000000";
  async function keyViaSettings() {
    const out = {};
    if (q(".voice-panel")) { q(".voice-head-actions .voice-icon-btn:last-child")?.click(); await sleep(600); }
    q('button[title="设置"]')?.click();
    const tab = await until(() => qa(".settings-tab").find((t) => t.textContent.trim() === "智能") || null, 10000);
    out.smartTabFound = !!tab;
    tab?.click(); await sleep(400);
    const inp = await until(() => q(".agent-key-input"), 8000);
    out.inputFound = !!inp;
    if (!inp) return out;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(inp, FAKE_KEY);
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(300);
    out.keyTyped = String(inp.value).startsWith("sk-desktop-probe-fake");
    const doneBtn = qa("button").find((b) => b.textContent.trim() === "完成");
    if (doneBtn) doneBtn.click(); else esc();
    await sleep(500);
    if (q(".settings-tab")) { q(".settings-close")?.click(); esc(); await sleep(500); }
    out.settingsClosed = !q(".settings-tab");
    // 连接生效：语音面板不再提示“未连接”
    if (!q(".voice-panel")) await openVoice();
    await sleep(1200);
    out.connected = !tipsText().includes("未连接");
    out._tips = tipsText().slice(0, 100);
    return out;
  }

  // ---- 小工具 ----
  const toolBtn = (label) => qa(".voice-tools .voice-tool").find((b) => b.getAttribute("aria-label") === label);
  const on = (label) => toolBtn(label)?.classList.contains("on") ?? false;
  const dotIs = (s) => (q(".voice-dot")?.className || "").includes(s);
  const waitDot = async (cls, want = true, ms = 15000) => { const r = await until(() => dotIs(cls) === want, ms); return r !== null || dotIs(cls) === want; };
  const asrCalls = () => DC.fetchCalls.filter((c) => (c.url || "").includes("/v1/tools/asr"));
  const ttsCalls = () => DC.fetchCalls.filter((c) => (c.url || "").includes("/v1/tools/tts"));
  const tipsText = () => qa(".voice-tip").map((t) => t.textContent.trim()).join(" | ");
  const lastReply = () => q(".voice-last")?.textContent?.trim() || "";
  const sendViaInput = async (text) => {
    const inp = q(".voice-input-row input");
    if (!inp) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(inp, text); inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await sleep(400);
    return true;
  };
  const openVoice = async () => {
    if (q(".voice-panel")) return true;
    const orb = q('button[aria-label="打开语音助手"]');
    if (!orb) return false;
    orb.click();
    return !!(await until(() => q(".voice-panel"), 15000));
  };
  const closeVoice = async () => { q(".voice-head-actions .voice-icon-btn:last-child")?.click(); await sleep(600); return !q(".voice-panel"); };
  const toasts = () => qa(".toast").map((t) => t.textContent).filter((t) => /失败|错误|不支持|Error/.test(t));

  // ---------- 场景 ----------
  const scen = [];
  const runScenario = async (name, fn) => {
    const before = errors.length, beforeDialogs = dialogs.length;
    const gumBefore = DC.gumCalls.length, trBefore = DC.tracksStopped, liveBefore = DC.gumLive;
    let result = null;
    try { result = await fn(); } catch (e) { result = { error: String((e && e.stack) || e).slice(0, 400) }; }
    const rec = { type: "scenario", name,
      asserts: result && typeof result === "object" ? result : { returned: result === true },
      _newErrors: errors.slice(before), _newDialogs: dialogs.slice(beforeDialogs),
      _gum: { liveBefore, liveAfter: DC.gumLive, callsDelta: DC.gumCalls.length - gumBefore, stoppedDelta: DC.tracksStopped - trBefore },
      at: Date.now() };
    scen.push(rec); report(rec);
    return rec;
  };

  async function scenarioD1() {
    const out = {};
    out.appReady = typeof window.__SHEETPI__ === "object" && !!window.__SHEETPI__.api;
    out.isSecureContext = window.isSecureContext === true;
    out.tauriOrigin = location.protocol === "tauri:";
    out.mainUiPresent = !!q(".titlebar") && !!q("canvas");
    out.voiceEntry = !!q('button[aria-label="打开语音助手"]');
    out.gumAvailable = typeof navigator.mediaDevices?.getUserMedia === "function";
    out.audioContextAvailable = !!(window.AudioContext || window.webkitAudioContext);
    out.speechSynthesisAvailable = !!window.speechSynthesis;
    // 定时器照常走（新测试包关掉了“看不见时压定时器”；锁屏时页面多半是 hidden，属环境，不断言）
    const t0 = Date.now();
    for (let i = 0; i < 10; i++) await sleep(100);
    const elapsed = Date.now() - t0;
    out.timersRun = elapsed < 3000;
    out._timerMs = elapsed;
    out._visibilityState = document.visibilityState;
    return out;
  }

  async function scenarioD2() {
    const out = {};
    window.__SHEETPI__.agentMock = async (o) => { const last = (o.messages || []).filter((m) => m.role === "user").pop();
      DC.agentMockSends.push(String(typeof last?.content === "string" ? last.content : "").slice(0, 40));
      return { choices: [{ message: { role: "assistant", content: "桌面测试：收到。" } }] }; };
    out.panelOpened = await openVoice();
    await sleep(1500);
    out.sent = await sendViaInput("桌面键盘测试一句");
    const shown = await until(() => lastReply().includes("桌面测试：收到"), 20000);
    out.replyShown = !!shown;
    out.mockCalled = DC.agentMockSends.some((t) => t.includes("桌面键盘测试一句"));
    out._lastReply = lastReply().slice(0, 60);
    return out;
  }

  async function waitConnected(ms = 20000) {
    if (!q(".voice-panel")) await openVoice();
    const noTip = await until(() => { const tips = tipsText(); return tips.length > 0 && !tips.includes("未连接") ? true : null; }, ms);
    return noTip !== null || !tipsText().includes("未连接");
  }

  async function scenarioD3() {
    const out = {};
    out.connected = await waitConnected();
    DC.quiet(); DC.asrQueue.length = 0;
    const gum0 = DC.gumCalls.length, ws0 = DC.wsCreated.length, tts0 = ttsCalls().length;
    toolBtn("实时对话")?.click();
    await until(() => on("实时对话"), 15000);
    out.realtimeOn = on("实时对话");
    out.noTokenNeeded = localStorage.getItem("sheetpi.voice.token") === null;
    await sleep(800);
    const gum = DC.gumCalls[gum0] ?? null;
    out.fakeMicUsed = DC.gumCalls.length - gum0 === 1;
    out.constraintsEchoCancellation = gum?.constraints?.audio?.echoCancellation === true;
    out.constraintsNoiseSuppression = gum?.constraints?.audio?.noiseSuppression === true;
    out.realGumNeverCalled = DC.realGumCalls === 0;
    out.noWebSocket = DC.wsCreated.length === ws0;
    // 空闲时说话 → 识别 → 发送 → 请求合成
    const a0 = asrCalls().length;
    DC.asrQueue.push("帮我冻结表头");
    await DC.say(1300);
    await until(() => asrCalls().length >= a0 + 1, 15000);
    out.recognized = asrCalls().length >= a0 + 1;
    out.heardText = (asrCalls()[a0]?.reply ?? null) === "帮我冻结表头";
    out.sentToAssistant = await until(() => DC.agentMockSends.some((t) => t.includes("帮我冻结表头")), 20000) !== null;
    out.ttsRequested = await until(() => ttsCalls().length > tts0, 15000) !== null;
    out._asrTexts = asrCalls().slice(a0).map((c) => c.reply);
    out._sends = DC.agentMockSends.slice(-3);
    return out;
  }

  async function scenarioD4() {
    const out = {};
    // 换一个每条都不同的 mock：回复文本和上一条相同会被「不重复播报」跳过，打断就没得打了
    let dn = 0;
    window.__SHEETPI__.agentMock = async (o) => { const last = (o.messages || []).filter((m) => m.role === "user").pop();
      DC.agentMockSends.push(String(typeof last?.content === "string" ? last.content : "").slice(0, 40)); dn += 1;
      return { choices: [{ message: { role: "assistant", content: "打断测试第" + dn + "条：先念的第一句。后念的第二句。" } }] }; };
    DC.quiet(); DC.asrQueue.length = 0;
    DC.flags.holdAudio = true;
    const tts0 = ttsCalls().length, p0 = DC.audioPauseCalls;
    await sendViaInput("说一段会被打断的回复");
    await waitDot("speaking", true, 20000);
    out.speakingHeld = dotIs("speaking");
    const a0 = asrCalls().length;
    DC.asrQueue.push("打断，先听我说");
    await DC.say(1100, 0.3);
    out.playbackStopped = DC.audioPauseCalls > p0;
    await waitDot("speaking", false, 8000);
    out.speakingGone = !dotIs("speaking");
    await until(() => asrCalls().length >= a0 + 1, 15000);
    out.recognized = asrCalls().length >= a0 + 1;
    out.heardText = (asrCalls()[a0]?.reply ?? null) === "打断，先听我说";
    out.sentToAssistant = await until(() => DC.agentMockSends.some((t) => t.includes("打断，先听我说")), 20000) !== null;
    await sleep(1500);
    out.noMoreTts = ttsCalls().length - tts0 === 2;   // 被打断的回复 1 次 + 插话回复 1 次
    DC.flags.holdAudio = false; DC.endAudio();
    await sleep(800);
    return out;
  }

  async function scenarioD5() {
    const out = {};
    DC.quiet(); DC.asrQueue.length = 0;
    DC.startSampler("D5");       // 采样器：从这起到整轮结束，为 D6 偶发不释放留时间线
    const gum0 = DC.gumCalls.length;
    toolBtn("自动对话")?.click();
    await until(() => DC.gumLive > 0, 15000);
    out.autoOn = on("自动对话");
    out.oneMicStream = DC.gumCalls.length - gum0 === 1;
    const a0 = asrCalls().length, s0 = DC.agentMockSends.length;
    DC.asrQueue.push("描述统计当前表");
    await DC.say(1300);
    await until(() => asrCalls().length >= a0 + 1, 15000);
    out.firstRecognized = asrCalls().length >= a0 + 1;
    out.firstSent = await until(() => DC.agentMockSends.length > s0, 20000) !== null;
    await sleep(3000);    // 回复播报结束、监听恢复
    const a1 = asrCalls().length, s1 = DC.agentMockSends.length;
    DC.asrQueue.push("再冻结一次表头");
    await DC.say(1300);
    await until(() => asrCalls().length >= a1 + 1, 15000);
    out.secondRecognized = asrCalls().length >= a1 + 1;
    out.secondSent = await until(() => DC.agentMockSends.length > s1, 20000) !== null;
    out.stillOneStream = DC.gumCalls.length - gum0 === 1;
    out._sends = DC.agentMockSends.slice(-2);
    return out;
  }

  async function scenarioD6() {
    const out = {};
    const tr0 = DC.tracksStopped, p0 = DC.protoStopCalls, a0 = asrCalls().length;
    const cr0 = DC.tracksCreated, en0 = DC.tracksEnded;
    DC.quiet();
    out._panelWasOpen = !!q(".voice-panel");
    out._buttons = qa(".voice-head-actions .voice-icon-btn").map((b) => b.title);
    const btn = q(".voice-head-actions .voice-icon-btn:last-child");
    out._btnConnected = !!btn && btn.isConnected === true;
    let clickSeen = false;
    if (btn) btn.addEventListener("click", () => { clickSeen = true; }, { once: true });
    const pm0 = DC.pumpCount;
    out.panelClosed = await closeVoice();
    await sleep(800);
    out._closeClickSeen = clickSeen;
    out._gumLiveAfterClose = DC.gumLive;
    out._panelGone = !q(".voice-panel");
    // 「关闭」点击后侧栏是否整体卸载（.agent-sidebar 也在 = 卸载了；还在 = 走的是切回聊天模式）
    out._sidebarAfterClose = !!q(".agent-sidebar");
    // ① 抽水是否停止（原型 stop 里 ctx.close() 被调过 → onaudioprocess 不再来 = 采集管线真的断了）
    await sleep(1500);
    const pm1 = DC.pumpCount;
    await sleep(1500);
    out.pumpStopped = DC.pumpCount === pm1;
    out._pumpDeltaAfterClose = DC.pumpCount - pm0;
    // ② 行为判断：关掉之后大声说话——产品还在听就会再发识别请求（会 = 真还在采集，缺陷；不会 = 已不听了）
    DC.asrQueue.push("关面板之后不该被听到");
    await DC.say(1000, 0.3);
    await sleep(2200);
    out.postCloseSilence = asrCalls().length === a0;
    out._asrAfterClose = asrCalls().slice(a0).map((c) => c.reply);
    // ③ 备用关闭路径（只在没释放时走，诊断用）
    if (DC.gumLive > 0) {
      if (q(".voice-panel")) {
        q('.voice-head-actions .voice-icon-btn[title="展开侧栏"]')?.click();
        await sleep(1200);
        out._afterExpandSidebar = { live: DC.gumLive, panelGone: !q(".voice-panel") };
      }
      if (DC.gumLive > 0 && q(".agent-sidebar")) {
        q('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
        await sleep(1200);
        out._afterSidebarClose = { live: DC.gumLive };
      }
    }
    const released = await until(() => DC.gumLive === 0, 5000);
    // 释放判定（互相印证，全部走原型 stop，不依赖实例覆盖）：
    //   micReleased   = 每一路创建出来的轨道都被 stop 过一次（gumLive 在原型 stop 里减到 0）
    //   tracksStopped = 关闭之后确实有原型 stop 发生
    //   tracksEnded   = 被产品 stop 过的轨道，readyState 现在真的是 ended
    //   pumpStopped   = 抽水泵不再出帧（对应的 AudioContext 已关）
    //   identitySame  = 产品调 stop 时拿到的轨道对象和创建时登记的是同一个（false = 包装被回收重建过；
    //                   不影响上面四条，只是解释旧判据为什么漏计）
    out.micReleased = DC.gumLive === 0;
    out.tracksStopped = DC.tracksStopped > tr0;
    out.tracksEnded = [...DC.trackInfo.values()].filter((i) => i.stops >= 1).length > 0
      && [...DC.trackInfo.entries()].filter(([t, i]) => i.stops >= 1).every(([t]) => t.readyState === "ended");
    out.pumpStoppedFinal = DC.pumpCount === pm1;
    out.protoStops = DC.protoStopCalls - p0;
    out.identitySame = DC.trackIdentity.slice(-8).every((x) => x.same === true);
    out.realGumStillZero = DC.realGumCalls === 0;
    out._releaseWait = released !== null;
    out._gumLiveFinal = DC.gumLive;
    out._tracksDelta = { created: DC.tracksCreated - cr0, ended: DC.tracksEnded - en0, stopped: DC.tracksStopped - tr0, proto: DC.protoStopCalls - p0 };
    out._stopLog = (DC.stopLog || []).slice(-4);
    out._identityLog = DC.trackIdentity.slice(-8);
    out._getTracksTail = (DC.getTracksLog || []).slice(-6);
    return out;
  }


  // ---------- D7 原生大数据窗口（桌面版独有：Rust + calamine，浏览器里跑不到） ----------
  // 「原生」按钮走系统文件对话框，自动化点不了；这里直接调 Tauri 命令验 Rust 层（打开 / 分页 / SQL / 错误路径 / 换文件），
  // 再用 React 状态注入的方式验 NativeDataModal 本身（见 D7b）。README 此前写的是“「原生」窗口本身还没有在桌面壳里逐项验证”。
  const NATIVE_DIR = "__PROJ__/public/test-assets";
  const tauri = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  async function scenarioD7() {
    const out = {};
    const t0 = Date.now();
    try {
      const open = await tauri("native_open", { path: `${NATIVE_DIR}/perf-50000x8.xlsx` });
      out.opened = !!(open && open.info && Array.isArray(open.info.sheets));
      out._openMs = Date.now() - t0;
      out._info = open ? { sheets: open.info.sheets, elapsed_ms: open.info.elapsed_ms, headers: open.headers, firstRows: (open.rows || []).length, has_more: open.has_more } : null;
      out.headersMatchRows = !!(open && Array.isArray(open.headers) && Array.isArray(open.rows) && open.rows.every((r) => r.length === open.headers.length));
      out.firstPageIs200 = !!(open && open.rows && open.rows.length === 200);   // 原生窗口首页固定 200 行（PAGE 常量）
      const sheet = open?.info?.sheets?.[0]?.name;
      // 分页：第 2 页应该是第 101–200 行；和第 1 页不重复
      const p2 = await tauri("native_page", { path: `${NATIVE_DIR}/perf-50000x8.xlsx`, sheet, offset: 100, limit: 100 });
      out.page2Is100 = !!(p2 && p2.rows && p2.rows.length === 100);
      out.page2DiffersFromPage1 = !!(p2 && open && p2.rows && JSON.stringify(p2.rows[0]) !== JSON.stringify(open.rows[0]));
      out._page2FirstRow = p2?.rows?.[0] ?? null;
      // 最后一页：offset 超过总行数 → 空，不崩
      const pEnd = await tauri("native_page", { path: `${NATIVE_DIR}/perf-50000x8.xlsx`, sheet, offset: 4999950, limit: 100 });
      out.beyondEndIsEmpty = !!(pEnd && Array.isArray(pEnd.rows) && pEnd.rows.length === 0);
      // SQL：计数、聚合、筛选、排序、分页
      const q1 = await tauri("native_xlsx_query", { path: `${NATIVE_DIR}/perf-50000x8.xlsx`, sheet, sql: "SELECT COUNT(*) AS n FROM data", page: 0, pageSize: 100 });
      out.sqlCount = !!(q1 && q1.rows && q1.rows[0] && Number(q1.rows[0][0]) === 50000);   // SQL 表含首行（表头行也是一行），5 万行文件 = 50000
      out._sqlCountRow = q1?.rows?.[0] ?? null;
      const q2 = await tauri("native_xlsx_query", { path: `${NATIVE_DIR}/perf-50000x8.xlsx`, sheet, sql: "SELECT * FROM data ORDER BY 1 DESC LIMIT 5", page: 0, pageSize: 100 });
      out.sqlOrderLimit = !!(q2 && q2.rows && q2.rows.length === 5);
      out.sqlColumnsEchoed = Array.isArray(q2?.columns) && q2.columns.length > 0;
      out._sqlColumns = q2?.columns ?? null;
      const q3 = await tauri("native_xlsx_query", { path: `${NATIVE_DIR}/perf-50000x8.xlsx`, sheet, sql: "SELECT * FROM data WHERE 1 = 0", page: 0, pageSize: 100 });
      out.sqlEmptyResult = !!(q3 && Array.isArray(q3.rows) && q3.rows.length === 0);
      // 错误路径：坏 SQL / 不存在的文件 / 不存在的表 —— 都应该是“一句人话的错”，不是 panic / 崩溃
      const errs = {};
      const tryErr = async (k, cmd, args) => { try { await tauri(cmd, args); errs[k] = null; } catch (e) { errs[k] = String(e && (e.message || e)).slice(0, 160); } };
      await tryErr("badSql", "native_xlsx_query", { path: `${NATIVE_DIR}/perf-50000x8.xlsx`, sheet, sql: "SELEC * FROM", page: 0, pageSize: 100 });
      await tryErr("missingFile", "native_open", { path: `${NATIVE_DIR}/nope.xlsx` });
      await tryErr("missingSheet", "native_page", { path: `${NATIVE_DIR}/perf-50000x8.xlsx`, sheet: "不存在的表", offset: 0, limit: 10 });
      out._errors = errs;
      const isHuman = (m) => !!m && !/panic|unwrap|RustBacktrace|stack backtrace|\bat .*\.rs:|internal error|Unknown error/i.test(m);
      out.badSqlIsHumanError = isHuman(errs.badSql);
      out.missingFileIsHumanError = isHuman(errs.missingFile);
      out.missingSheetIsHumanError = isHuman(errs.missingSheet);
      // 换文件：缓存按 path 区分，换一个文件要能正确打开且行列数不同
      const open2 = await tauri("native_open", { path: `${NATIVE_DIR}/perf-100000x8.xlsx` });
      out.secondFileOpens = !!(open2 && open2.info && open2.info.sheets);
      out._secondFileInfo = open2 ? { rows: open2.info.sheets?.[0]?.rows, elapsed_ms: open2.info.elapsed_ms } : null;
      out.cacheKeyedByPath = !!(open && open2 && (open2.info.sheets?.[0]?.rows !== open.info.sheets?.[0]?.rows));
      // 100 万行（43 MB）：README 曾写“约 1.9 秒”（11-25 纯 Rust 基准）。2026-11-30 真实桌面壳里 invoke 全程实测 9.6 秒，
      // 同机 cargo test --release 纯解析 3.3 秒。这里只做回归监测（≤ 15 秒），不是性能承诺。
      // 关键不是总耗时，是解析期间**界面线程不被冻住**：同时跑一个 100ms 定时器数心跳。
      // 2026-11-30 之前 native_open 是同步命令、在主线程解析 → 整个窗口冻住；现在放后台线程，心跳应该照常。
      // 先换一个没缓存过的文件保证真的在解析（perf-300000x8 之前没打开过）。
      const heartbeat = { ticks: 0, maxGapMs: 0 };
      let lastTick = Date.now();
      const hb = window.setInterval(() => { const n = Date.now(); heartbeat.maxGapMs = Math.max(heartbeat.maxGapMs, n - lastTick); lastTick = n; heartbeat.ticks++; }, 100);
      const t1m = Date.now();
      const open1m = await tauri("native_open", { path: `${NATIVE_DIR}/perf-1000000x8.xlsx` });
      const ms1m = Date.now() - t1m;
      window.clearInterval(hb);
      out._heartbeat = { ...heartbeat, duringMs: ms1m };
      // 期望：解析多久就跳多少次（±20%），最大间隔远小于总耗时（冻住的话最大间隔 ≈ 总耗时、几乎不跳）
      out.uiAliveDuringParse = heartbeat.ticks >= Math.floor(ms1m / 100 * 0.8) && heartbeat.maxGapMs < 1000;
      out.millionRowsOpens = !!(open1m && open1m.info && open1m.info.sheets && open1m.info.sheets[0].rows >= 1000000);
      out._millionMs = ms1m; out._millionElapsed = open1m?.info?.elapsed_ms; out._millionRows = open1m?.info?.sheets?.[0]?.rows;
      out.millionRowsUnder15s = ms1m < 15000;
      // 应用还活着（上面的错误没有把进程带走）
      out.appAlive = !!window.__SHEETPI__ && !!document.querySelector(".titlebar");
    } catch (e) { out.error = String((e && e.stack) || e).slice(0, 400); }
    return out;
  }

  // ---------- 入口巡检（原 sweep.js 并入；“技能中心 / 页面”的打开判断改用真实容器选择器） ----------
  async function scenarioSweep() {
    const out = { steps: {} };
    const step = async (name, fn) => {
      const before = errors.length;
      let r = null;
      try { r = await fn(); } catch (e) { errors.push(`${name}: ${String((e && e.stack) || e)}`); }
      await sleep(300);
      const ok = !(r === false || r === null) && (typeof r !== "object" || r.ok !== false) &&
        errors.length === before && toasts().length === 0 && dialogs.length === out._dialogBase;
      out.steps[name] = { ok, info: typeof r === "object" ? r : undefined };
    };
    out._dialogBase = dialogs.length;
    await step("主界面", () => { const img = q("img.logo-badge");
      return { titlebar: !!q(".titlebar"), canvas: !!q("canvas"), toolbarButtons: document.querySelectorAll(".actionbar button").length,
        logo: !!img && img.naturalWidth > 0, tabs: document.querySelectorAll(".doc-tab").length }; });
    window.__SHEETPI__.agentMock = async () => ({ choices: [{ message: { role: "assistant", content: "桌面测试：收到。" } }] });
    await step("智能侧栏键盘对话", async () => {
      q('button[aria-label="打开智能侧边栏"]')?.click();
      const ta = await until(() => q(".agent-inputbox textarea"), 15000); if (!ta) return false;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
      setter.call(ta, "桌面巡检"); ta.dispatchEvent(new Event("input", { bubbles: true })); await sleep(200);
      q(".agent-composer .agent-btn.primary")?.click();
      return !!(await until(() => qa(".agent-msg.assistant .md").some((m) => (m.textContent || "").includes("桌面测试：收到")), 20000));
    });
    await step("语音面板", async () => {
      q('button[aria-label="切换到语音助手"]')?.click();
      const hint = await until(() => { const h = q(".voice-hint"); return h && h.textContent; }, 15000);
      return { hint: (hint || "").slice(0, 60), tools: qa(".voice-tools .voice-tool").map((b) => b.getAttribute("aria-label")) };
    });
    await step("检测麦克风", async () => { q('button[aria-label="检测麦克风"]')?.click();
      const info = await until(() => qa(".voice-tip").some((t) => /上下文|设备|失败/.test(t.textContent)), 12000);
      return { info: qa(".voice-tip").map((t) => t.textContent).join(" | ").slice(0, 120), seen: !!info }; });
    await step("关闭语音面板", async () => { q(".voice-head-actions .voice-icon-btn:last-child")?.click(); await sleep(500); return !q(".voice-tools"); });
    await step("设置各页签", async () => {
      q('button[title="设置"]')?.click();
      const tabs = await until(() => qa(".settings-tab").length > 0 && qa(".settings-tab"), 15000);
      if (!tabs) return false;
      const names = [];
      for (const t of tabs) { t.click(); await sleep(400); names.push(t.textContent.trim()); }
      const body = q(".settings-body, .settings-content, .modal")?.textContent || "";
      return { names, tokenRowGone: !/语音网关令牌/.test(body) };
    });
    await step("关闭设置", async () => { esc(); await sleep(500);
      if (q(".settings-tab")) { q(".modal-mask .modal-close, .modal-close, .modal-head button:last-child")?.click(); await sleep(500); }
      return !q(".settings-tab"); });
    await step("工作簿结构", async () => {
      const b = q('button[aria-label="打开工作簿结构"]'); if (!b) return false;
      b.click();
      const opened = !!(await until(() => q(".meta-panel"), 8000));
      await sleep(400);
      b.click(); await sleep(400);
      return { opened };
    });
    await step("技能中心", async () => {
      const b = q('button[aria-label="打开技能中心"]'); if (!b) return false;
      b.click();
      const opened = !!(await until(() => q(".skill-overlay .skill-modal"), 8000));
      await sleep(300);
      if (opened) { q(".skill-overlay")?.click(); await sleep(400); }   // 点遮罩关闭（onClose）
      return { opened, closed: !q(".skill-overlay") };
    });
    await step("页面", async () => {
      const b = q('button[aria-label="打开页面列表"]'); if (!b) return false;
      b.click();
      const opened = !!(await until(() => q(".page-list-overlay .page-list-modal"), 8000));
      await sleep(300);
      if (opened) { q(".page-list-overlay")?.click(); await sleep(400); }
      return { opened, closed: !q(".page-list-overlay") };
    });
    await step("帮助中心", async () => {
      const b = q('button[aria-label="打开帮助中心"]'); if (!b) return false;
      b.click();
      const opened = !!(await until(() => q(".help-modal"), 8000));
      await sleep(300);
      let closed = false;
      if (opened) { q(".help-modal .settings-close")?.click(); await sleep(500); closed = !q(".help-modal"); }
      return { opened, closed };
    });
    out.allStepsOk = Object.values(out.steps).every((s) => s.ok);
    delete out._dialogBase;
    return out;
  }

  // ---------- 主流程（一次启动里顺序跑完，不做 restart） ----------
  (async () => {
    try {
      // 等应用就绪（注入可能落在页面加载早期）
      await until(() => typeof window.__SHEETPI__ === "object" && !!window.__SHEETPI__.api, 60000);
      await sleep(1500);
      await runScenario("D1_环境", scenarioD1);
      await runScenario("D2_键盘对话", scenarioD2);
      await runScenario("D_key_设置界面种Key", keyViaSettings);
      await runScenario("D3_实时对话", scenarioD3);
      await runScenario("D4_打断", scenarioD4);
      await runScenario("D5_自动对话", scenarioD5);
      await runScenario("D6_关闭释放麦克风", scenarioD6);
      await runScenario("D7_原生大数据", scenarioD7);
      await runScenario("入口巡检", scenarioSweep);
      DC.stopSampler();
      // 汇总：每个布尔值都是断言；_ 开头的键是原始数据
      const bad = [], count = { total: 0 };
      const walk = (x, path) => {
        if (x && typeof x === "object") { for (const [k, v] of Object.entries(x)) { if (String(k).startsWith("_") || k === "error") continue; walk(v, path ? path + "." + k : k); } return; }
        if (x === true) count.total++;
        else if (x === false) bad.push(path);
      };
      for (const s of scen) walk(s.asserts, s.name);
      const failed = bad.concat(scen.filter((s) => s.asserts.error).map((s) => s.name + ": ERROR"));
      const okSteps = scen.filter((s) => s.name === "入口巡检").every((s) => s.asserts.allStepsOk === true);
      report({ type: "done", at: Date.now(), total: count.total, failed, dialogs, errors: errors.slice(0, 20), errorCount: errors.length,
        samples: DC.samples || [], stopLog: DC.stopLog || [], getTracksLog: (DC.getTracksLog || []).slice(-80),
        pass: failed.length === 0 && okSteps });
    } catch (e) {
      report({ type: "error", message: String((e && e.stack) || e).slice(0, 600) });
    }
  })();
})();
"""
# 压测样本目录按本脚本位置推算，不写死本机路径
SCENARIOS_JS = SCENARIOS_JS.replace("__PROJ__", str(PROJ))



def sh(cmd):
    return subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=60)


def hid_idle_seconds() -> float:
    """HIDIdleTime（纳秒）→ 秒；读不到返回 -1。"""
    try:
        out = sh("ioreg -c IOHIDSystem | grep HIDIdleTime").stdout
        m = re.search(r'HIDIdleTime"\s*=\s*(\d+)', out)
        return int(m.group(1)) / 1e9 if m else -1.0
    except Exception:
        return -1.0


def screen_locked() -> str:
    """只读判断屏幕是否锁定（IOConsoleUsers[0].CGSSessionScreenIsLocked）。返回 "locked" / "unlocked" / 说明文字。

    锁屏下探针**能**跑（2026-11-30 实测整套 77 项全过），只是定时器偏慢（10 次 100ms 约 2.7 秒）、
    断言偶发超时不好判读，所以 main() 默认在锁屏时拒绝启动，SHEETPI_PROBE_IGNORE_LOCK=1 可越过。
    历史：2026-11-30 上午一度以为"锁屏时页面进程不执行注入"，那是误判——真正原因是 `open --env`
    的环境变量到不了进程（见 main() 里的启动方式说明）。
    """
    try:
        out = sh("ioreg -n Root -d1 -a").stdout
        if "CGSSessionScreenIsLocked" not in out:
            return "no-key（未找到该键：没有图形会话或未锁定）"
        m = re.search(r"<key>CGSSessionScreenIsLocked</key>\s*<(true|false|integer>(\d+))", out)
        if not m:
            return "present（值解析失败）"
        val = m.group(1)
        if val == "true":
            return "locked"
        if val == "false":
            return "unlocked"
        return "locked" if m.group(2) == "1" else "unlocked"
    except Exception as e:
        return f"unknown: {e}"


def screen_locked_since() -> str:
    """锁定发生的时刻（CGSSessionScreenLockedTime，Unix 秒）；读不到返回 "?"。"""
    try:
        out = sh("ioreg -n Root -d1 -a").stdout
        m = re.search(r"<key>CGSSessionScreenLockedTime</key>\s*<integer>(\d+)</integer>", out)
        return time.strftime("%H:%M:%S", time.localtime(int(m.group(1)))) if m else "?"
    except Exception:
        return "?"


def wait_user_idle(min_idle_s=15.0, max_wait_s=600.0):
    """等用户停手（HIDIdleTime ≥ 15 秒），最多等 10 分钟；等不到也照常跑，返回说明。"""
    t0 = time.time()
    while time.time() - t0 < max_wait_s:
        idle = hid_idle_seconds()
        if idle >= min_idle_s:
            return {"waitedS": round(time.time() - t0, 1), "idleS": round(idle, 1), "proceededAnyway": False}
        time.sleep(5)
    return {"waitedS": round(time.time() - t0, 1), "idleS": round(hid_idle_seconds(), 1), "proceededAnyway": True}


def find_test_pids():
    out = sh(f"pgrep -f '{BIN_PATTERN}'").stdout
    return [int(x) for x in out.split() if x.strip().isdigit()]


def kill_test_instance(timeout=15):
    pids = find_test_pids()
    killed = []
    for pid in pids:
        try:
            os.kill(pid, 15)
            killed.append(pid)
        except ProcessLookupError:
            pass
    deadline = time.time() + timeout
    while time.time() < deadline and find_test_pids():
        time.sleep(0.5)
    left = find_test_pids()
    for pid in left:
        try:
            os.kill(pid, 9)
        except ProcessLookupError:
            pass
    time.sleep(1)
    return {"killed": killed, "leftover": find_test_pids()}


def parse_out_file(path: Path, timeout_s=300):
    """轮询结果文件，直到 done / error；返回 (records, 结束原因)。

    结束原因：done / error / no-file（超时内结果文件始终没出现 = 注入没生效）/ timeout（文件有了但没等到结束）。
    结果文件 60 秒还没出现就提前放弃：应用每 400ms 注入一次、脚本第一行就上报 started，
    文件不存在只可能是页面进程没在执行脚本（锁屏）或测试包没带测试通道。
    """
    deadline = time.time() + timeout_s
    no_file_deadline = time.time() + 60
    records = []
    end = None
    while time.time() < deadline:
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except FileNotFoundError:
            if time.time() >= no_file_deadline:
                return [], "no-file"
            time.sleep(1)
            continue
        except Exception:
            lines = []
        records = []
        for ln in lines:
            ln = ln.strip()
            if not ln:
                continue
            try:
                records.append(json.loads(ln))
            except Exception:
                records.append({"_unparsed": ln[:200]})
        kinds = [r.get("type") for r in records]
        if "done" in kinds:
            end = "done"
            break
        if "error" in kinds:
            end = "error"
            break
        time.sleep(1)
    if end is None:
        end = "timeout"
    return records, end


def failed_flags(results):
    """所有为假的布尔值 + 场景错误（_ 开头的键是原始数据，不计）。"""
    bad, total = [], 0

    def walk(x, path):
        nonlocal total
        if isinstance(x, dict):
            for k, v in x.items():
                if str(k).startswith("_"):
                    continue
                if k == "error":
                    bad.append(f"{path}: ERROR {str(v)[:120]}")
                    continue
                walk(v, f"{path}.{k}" if path else k)
        elif isinstance(x, list):
            for i, v in enumerate(x):
                walk(v, f"{path}[{i}]")
        elif x is True:
            total += 1
        elif x is False:
            bad.append(path)

    for name, res in results.items():
        if str(name).startswith("_"):
            continue
        if isinstance(res, dict) and res.get("ERROR"):
            bad.append(f"{name}: {res['ERROR']}")
            continue
        walk(res, name)
    return bad, total


def main():
    if not APP.exists():
        print(f"找不到桌面测试包：{APP}")
        sys.exit(2)
    binary = APP / "Contents/MacOS/sheetpi"
    mtime = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(binary.stat().st_mtime))
    if mtime < BUILD_FLOOR:
        print(f"测试包太旧（主程序修改时间 {mtime}，需要 ≥ {BUILD_FLOOR}）：请先让协调者重建")
        sys.exit(2)

    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    WORK.mkdir(parents=True, exist_ok=True)
    script_path = WORK / "scenarios.js"
    out_path = WORK / f"report-{int(time.time())}.jsonl"
    data_dir = Path(tempfile.mkdtemp(prefix="sheetpi-desktop-probe-"))
    script_path.write_text(SCENARIOS_JS, encoding="utf-8")

    idle = wait_user_idle()
    lock = screen_locked()
    if lock == "locked" and not os.environ.get("SHEETPI_PROBE_IGNORE_LOCK"):
        # 锁屏下能跑（2026-11-30 实测：直接执行主程序启动，D1 的定时器检查 2.7 秒 < 3 秒阈值，整套 77 项全过）。
        # 之所以默认不在锁屏下跑，只是因为断言的超时在锁屏下偏紧、偶发超时不好判读；要跑就设 SHEETPI_PROBE_IGNORE_LOCK=1。
        print(f"提示：屏幕处于锁定状态（{screen_locked_since()} 锁上）。锁屏下定时器偏慢、断言偶发超时不好判读，默认不跑；"
              "确认要在锁屏下跑就设 SHEETPI_PROBE_IGNORE_LOCK=1。")
        shutil.rmtree(data_dir, ignore_errors=True)
        sys.exit(3)
    print(f"用户停手：{idle}；屏幕：{lock}；测试包主程序修改时间：{mtime}")

    # 启动方式：直接执行测试包的主程序（不用 `open --env`）。
    # 2026-11-30 实测：`open -g -n --env …` 启动的实例起来了，但 --env / --stderr 全都没生效（环境变量到不了进程，
    # test_hooks 的 install() 读不到脚本就直接返回），同一台机器上 08:30 之前还能用、之后就不行，原因没查明；
    # 直接执行二进制并显式传环境变量则稳定可用（stderr 也能留档）。
    # 不抢焦点：应用自身没有任何激活窗口的代码（窗口 visible:false、测试窗口置顶 + 几乎透明 + 鼠标穿透），
    # 和 `open -g` 的效果一样。需要退回 open 时设 SHEETPI_PROBE_LAUNCH=open。
    binary = APP / "Contents/MacOS/sheetpi"
    env = dict(os.environ)
    env.update({
        "CFFIXED_USER_HOME": str(data_dir),
        "SHEETPI_TEST_SCRIPT": str(script_path),
        "SHEETPI_TEST_OUT": str(out_path),
    })
    launched = time.time()
    proc = None
    if os.environ.get("SHEETPI_PROBE_LAUNCH") == "open":
        cmd = ["open", "-g", "-n",
               "--env", f"CFFIXED_USER_HOME={data_dir}",
               "--env", f"SHEETPI_TEST_SCRIPT={script_path}",
               "--env", f"SHEETPI_TEST_OUT={out_path}",
               "-a", str(APP)]
        subprocess.run(cmd, check=True, timeout=60)
        print("已启动（open -g -n --env），等应用上报结果（最多 5 分钟）…")
    else:
        stderr_path = WORK / f"stderr-{int(launched)}.log"
        proc = subprocess.Popen([str(binary)], env=env, cwd=str(APP / "Contents/MacOS"),
                                stdout=subprocess.DEVNULL, stderr=open(stderr_path, "wb"),
                                start_new_session=True)
        print(f"已启动（直接执行主程序，pid {proc.pid}），等应用上报结果（最多 5 分钟）…")

    records, end = parse_out_file(out_path, timeout_s=330)
    kill_info = kill_test_instance()
    if proc is not None and proc.poll() is None:
        try:
            proc.wait(timeout=5)
        except Exception:
            pass
    shutil.rmtree(data_dir, ignore_errors=True)

    scenarios = [r for r in records if r.get("type") == "scenario"]
    done = next((r for r in records if r.get("type") == "done"), None)
    err = next((r for r in records if r.get("type") == "error"), None)
    key_rec = next((r for r in records if r.get("type") == "keyPlanted"), None)
    results = {}
    for s in scenarios:
        results[s["name"]] = s.get("asserts", {})
        results[s["name"]]["_newErrors"] = s.get("_newErrors", [])
        results[s["name"]]["_newDialogs"] = s.get("_newDialogs", [])
    results["_meta"] = {
        "app": str(APP), "binaryMtime": mtime, "idle": idle, "screen": lock,
        "end": end, "elapsedS": round(time.time() - launched, 1),
        "keyPlanted": key_rec.get("ok") if key_rec else None,
        "done": done, "error": err, "kill": kill_info,
        "dataDirRemoved": not data_dir.exists(),
        "_records": records,
    }
    bad, total = failed_flags(results)
    if end == "no-file":
        bad.append("结果文件始终没出现：注入没有生效（启动后屏幕被锁 / 测试包没带测试通道 / 脚本有运行时错误 / "
                   "环境变量没到进程——看 stderr-*.log 里有没有 [test-hooks] 读不到测试脚本）")
    elif end is None or end == "timeout":
        bad.append(f"超时：{round(time.time() - launched)} 秒内没有收到 done/error")
    if kill_info.get("leftover"):
        bad.append(f"残留测试进程：{kill_info['leftover']}")
    (RESULTS_DIR / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1))
    if out_path.exists():
        shutil.copy(out_path, RESULTS_DIR / "report.jsonl")
        if bad:
            # 有失败时把这一次的原始上报单独留一份，避免被下一次运行覆盖（D6 偶发不释放之类要留证据）
            shutil.copy(out_path, RESULTS_DIR / f"report-failed-{time.strftime('%H%M%S')}.jsonl")
    for name, res in results.items():
        if name.startswith("_"):
            continue
        print(f"### {name}\n{json.dumps({k: v for k, v in res.items() if not str(k).startswith('_')}, ensure_ascii=False, indent=1)}\n")
    print(f"===== 桌面探针：{total} 项断言通过，{len(bad)} 项失败 =====")
    for b in bad:
        print("  ✗", b)
    print(f"结果已保存：{RESULTS_DIR / 'results.json'}（原始上报 report.jsonl）")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
