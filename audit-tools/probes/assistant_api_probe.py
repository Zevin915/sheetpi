#!/usr/bin/env python3
"""助手本地 API · 独立验证探针（2026-12-16，给 docs/verify-20261216-assistant-api.md 的证据做复现用）。

不是门禁：每条只打印一行 `PROBE <编号> <json>`，不做断言；只有 app 起不来才非零退出。
全程 mock 模型（__SHEETPI__.agentMock），不花 key。自备环境，不依赖已经起着的 dev server：

    vite dev（隔离端口）→ headless Chrome 预热 → `pnpm tauri dev --features test-hooks`

- identifier 覆盖成 com.hz.sheetpi.apitest（本机跑着正式版也不会被单实例插件踢掉）；
- WebView 数据目录用 CFFIXED_USER_HOME 隔离（localStorage / IndexedDB 都是全新的）；
- 配置文件落在 ~/Library/Application Support/com.hz.sheetpi.apitest/assistant-api.json，
  跑完还原成跑之前的样子（跑之前没有就删掉）；
- 页面里的命令通道：控制服务（Python 起的回环 HTTP）+ 注入脚本轮询取命令。要执行的 JS 写在
  dist/__probe__/ 下（已 gitignore），由 vite 同源提供给页面加载——页面 CSP 没有 unsafe-eval，
  new Function 走不通，同源 <script src> 可以。放别的目录都试过不行：public/ 和 temp/ 下新建文件都会让
  vite 整页重载（页面里的命令循环跟着没了）；dist/ 被 vite 的 watcher 忽略，代价是 cargo 的
  rerun-if-changed 带着它，下一次启动多编十来秒。页面万一重载（启动初期 vite 优化依赖也会重载），
  pagehide 时上报 restart，test_hooks 会把脚本重新注入（只在启动后 90 秒内有效）。

跑法：/usr/bin/python3 audit-tools/probes/assistant_api_probe.py [组名 ...]
    surface   HTTP 面 / 鉴权矩阵 / 路由 / 参数校验 / 配置文件 / token 不外露 / 原始报文
    flow      发消息：docId 缺省、忙时 409、并发、确认卡与取消、澄清卡、注入文本、模型出错
    modes     自主 / 问答两种权限模式下 API 消息走到哪一步
    session   按 unit id 的会话归属、面板关着时读持久层、游标口径
    bridge     页面主线程被占住时：health 不受影响、桥类请求 504
    race      面板关着且这个文档有历史会话时，第一条 API 消息撞上会话恢复
    degrade   二次 / 三次启动：端口被占、配置文件损坏、webview 未就绪
默认全跑（三次启动）。
"""
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
API_IDENTIFIER = "com.hz.sheetpi.apitest"
CFG = Path.home() / ("Library/Application Support/%s/assistant-api.json" % API_IDENTIFIER)
PROBE_JS_DIR = ROOT / "dist" / "__probe__"   # dist/ 已 gitignore，且 vite 的 watcher 忽略它
PROBE_JS_URL = "/dist/__probe__/"
WORK = Path(tempfile.gettempdir()) / ("sapi-probe-%d" % os.getpid())

TAGS = {}


def show(name, **data):
    print("\nPROBE %s %s" % (name, json.dumps(data, ensure_ascii=False, default=str)), flush=True)


def free_port(start):
    port = start
    while True:
        s = socket.socket()
        try:
            s.bind(("127.0.0.1", port))
            s.close()
            return port
        except OSError:
            s.close()
            port += 1


def poll(fn, timeout_s, step=0.25):
    deadline = time.time() + timeout_s
    last = None
    while time.time() < deadline:
        last = fn()
        if last:
            return last
        time.sleep(step)
    return None


# ---------------------------------------------------------------------------
# 页面里的注入脚本：种偏好 → 重载 → 报到 → 轮询控制服务取命令
# ---------------------------------------------------------------------------

INJECT_TEMPLATE = r"""
(() => {
  if (window.__PROBE_LOADED__) return;
  window.__PROBE_LOADED__ = true;
  const CTRL = "http://127.0.0.1:__CTRL__";
  const report = (o) => { try { window.__TAURI_INTERNALS__.invoke("sheetpi_test_event", { payload: JSON.stringify(o) }); } catch (e) {} };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms, step = 250) => { const t = Date.now(); while (Date.now() - t < ms) { let v = null; try { v = fn(); } catch (e) {} if (v) return v; await sleep(step); } return null; };
  if (!sessionStorage.getItem("__PROBE_SEEDED__")) {
    sessionStorage.setItem("__PROBE_SEEDED__", "1");
    localStorage.setItem("sheetpi.ai.prefs.v1", JSON.stringify({ permissionMode: "__MODE__", keepHistory: true }));
    localStorage.setItem("sheetpi.ui.lang", "zh-CN");
    report({ type: "restart" });
    location.reload();
    return;
  }
  report({ type: "started" });
  const cspv = [];
  document.addEventListener("securitypolicyviolation", (e) => { cspv.push({ directive: e.violatedDirective, blocked: String(e.blockedURI).slice(0, 160), sample: String(e.sample || "").slice(0, 120), policy: String(e.originalPolicy || "").slice(0, 500) }); });
  window.addEventListener("error", (e) => { cspv.push({ runtime_error: String(e.message || "").slice(0, 300), src: String(e.filename || "").slice(-40), line: e.lineno, col: e.colno }); }, true);
  window.__CSPV__ = cspv;
  let ticks = 0;   // 定时器心跳：页面定时器被系统冻住时它不涨
  setInterval(() => { ticks++; }, 100);
  let currentCmd = null;
  window.addEventListener("pagehide", () => {
    try { navigator.sendBeacon(CTRL + "/bye?t=" + Date.now() + (currentCmd ? "&cmd=" + encodeURIComponent(currentCmd) : "")); } catch (e) {}
    try { window.__TAURI_INTERNALS__.invoke("sheetpi_test_event", { payload: JSON.stringify({ type: "restart" }) }); } catch (e) {}
  });
  const gen = Math.random().toString(36).slice(2);
  (async () => {
    const S = await until(() => (window.__SHEETPI__ && window.__SHEETPI__.api && window.__SHEETPI__.xlsxToSnapshot) ? window.__SHEETPI__ : null, 60000);
    try { await fetch(CTRL + "/hello?gen=" + gen + "&ready=" + (S ? 1 : 0), { cache: "no-store" }); } catch (e) {}
    if (!S) return;
    while (true) {
      let cmd = null;
      try {
        const r = await fetch(CTRL + "/next?gen=" + gen + "&t=" + Date.now(), { cache: "no-store" });
        cmd = await r.json();
      } catch (e) { await sleep(400); continue; }
      if (!cmd || !cmd.id) { await sleep(250); continue; }
      currentCmd = cmd.op + " " + (cmd.url || "");
      const out = { id: cmd.id };
      try {
        if (cmd.op === "eval") {
          delete window.__PROBE_EVAL__;
          const loaded = await new Promise((res) => {
            const s = document.createElement("script");
            s.src = cmd.url;
            s.onload = () => res(true);
            s.onerror = () => res(false);
            document.head.appendChild(s);
          });
          if (!loaded) {
            const meta = document.querySelector('meta[http-equiv="Content-Security-Policy" i]');
            let viaFetch = null;
            try { const r = await fetch(cmd.url, { cache: "no-store" }); const t = await r.text(); viaFetch = { st: r.status, ct: r.headers.get("content-type"), len: t.length, head: t.slice(0, 60), tail: t.slice(-80) }; } catch (e) { viaFetch = { err: String(e) }; }
            const perf = (performance.getEntriesByType("resource") || []).filter((x) => String(x.name).indexOf(cmd.url.split("?")[0]) >= 0).map((x) => ({ status: x.responseStatus, type: x.initiatorType, dur: Math.round(x.duration), size: x.transferSize }));
            out.result = { __load_failed: cmd.url, cspv: cspv.slice(-1), meta: String((meta || {}).content || "(none)").slice(0, 300), href: location.href, viaFetch, perf };
            throw new Error("__load_failed__");
          }
          const t0 = Date.now();
          while (!window.__PROBE_EVAL__ && Date.now() - t0 < 5000) await sleep(20);
          const fn = window.__PROBE_EVAL__;
          if (!fn) throw new Error("script did not define __PROBE_EVAL__");
          // 看门狗不能靠页面定时器（定时器被系统冻住时它也冻），用控制服务的慢响应当钟
          out.result = await Promise.race([fn(window.__SHEETPI__, sleep, report, CTRL),
            fetch(CTRL + "/slow?ms=" + Number(cmd.watchdog || 60000), { cache: "no-store" }).then(() => ({ __watchdog: "页面命令超过看门狗时限仍未返回（页面的定时器多半被系统冻住了）" }))]);
        } else if (cmd.op === "noop") {
          out.result = { pong: true, ticks, vis: document.visibilityState, hidden: document.hidden };
        } else {
          out.error = "bad op " + cmd.op;
        }
      } catch (e) {
        currentCmd = null;
        if (!(out.result && out.result.__load_failed)) out.error = String((e && e.stack) || e).slice(0, 900) + " | msg=" + String(e && e.message);
      }
      try { await fetch(CTRL + "/result?t=" + Date.now(), { method: "POST", body: JSON.stringify(out) }); } catch (e) {}
    }
  })();
})();
"""


class Control:
    """页面 ↔ 探针的控制服务：GET /next 取命令（长轮询）、POST /result 回结果。"""

    def __init__(self):
        self.port = free_port(5311)
        self.seq = 0
        self.queue = []
        self.results = {}
        self.lock = threading.Lock()
        self.cond = threading.Condition(self.lock)
        self.gen = None
        self.byes = []
        self.reqlog = []
        self.t0 = time.time()
        self.ready = threading.Event()
        ctl = self

        class H(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def _send(self, body):
                self.send_response(200)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "*")
                self.send_header("Content-Type", "application/json")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_OPTIONS(self):
                self.send_response(204)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "*")
                self.send_header("Content-Length", "0")
                self.end_headers()

            def log_request(self, code="-", size="-"):
                with ctl.cond:
                    ctl.reqlog.append((round(time.time() - ctl.t0, 2), (self.command or "?") + " " + (self.path or "").split("?t=")[0][:70]))
                    del ctl.reqlog[:-60]

            def do_GET(self):
                m = re.search(r"gen=([0-9a-z]+)", self.path or "")
                gen = m.group(1) if m else ""
                if (self.path or "").startswith("/hello"):
                    ready = "ready=1" in (self.path or "")
                    with ctl.cond:
                        ctl.gen = gen
                    if ready:
                        ctl.ready.set()
                    return self._send(b'{"ok":1}')
                if (self.path or "").startswith("/slow"):
                    mm = re.search(r"ms=(\d+)", self.path or "")
                    time.sleep(min(int(mm.group(1)) if mm else 1000, 20000) / 1000.0)
                    return self._send(b'{"ok":1}')
                if (self.path or "").startswith("/bye"):
                    with ctl.cond:
                        ctl.byes.append((round(time.time() - ctl.t0, 2), self.path[:200]))
                        ctl.cond.notify_all()
                    return self._send(b'{"ok":1}')
                if (self.path or "").startswith("/next"):
                    with ctl.cond:
                        if gen != ctl.gen or not ctl.queue:
                            ctl.cond.wait_for(lambda: gen != ctl.gen or bool(ctl.queue), timeout=22)
                        cmd = ctl.queue.pop(0) if (gen == ctl.gen and ctl.queue) else None
                    return self._send(json.dumps(cmd or {"id": None}).encode())
                self._send(b'{"id":null}')

            def do_POST(self):
                n = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(n)
                try:
                    o = json.loads(raw)
                except Exception:
                    o = {"id": None, "raw": raw[:500].decode("utf8", "replace")}
                with ctl.cond:
                    if o.get("id") is not None:
                        ctl.results[o["id"]] = o
                    ctl.cond.notify_all()
                self._send(b'{"ok":1}')

        class Srv(ThreadingHTTPServer):
            daemon_threads = True

            def handle_error(self, request, client_address):  # 页面重载时长轮询的连接会断，不是错误
                pass

        self.srv = Srv(("127.0.0.1", self.port), H)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def submit(self, cmd):
        with self.cond:
            self.seq += 1
            cmd["id"] = self.seq
            self.queue.append(cmd)
            self.cond.notify_all()
            return cmd["id"]

    def wait_result(self, cid, timeout):
        with self.cond:
            hit = self.cond.wait_for(lambda: cid in self.results, timeout=timeout)
            return self.results.pop(cid) if hit else None


# ---------------------------------------------------------------------------
# 页面里执行的 JS 片段
# ---------------------------------------------------------------------------

JS_HELPERS = r"""
const q = (s) => document.querySelector(s);
const panelOpen = () => !!q(".agent-sidebar");
const panelDom = () => [...document.querySelectorAll(".agent-msg")].map((n) => ((n.className || "").replace("agent-msg", "").trim() || "?") + ":" + ((n.querySelector(".agent-text") || n).textContent || "").slice(0, 70));
const cell = (ref) => { try { return S.api.getActiveWorkbook().getActiveSheet().getRange(ref).getValue(); } catch (e) { return "ERR:" + (e && e.message); } };
const unitId = () => { try { return String(S.api.getActiveWorkbook().getId()); } catch (e) { return ""; } };
const idbAll = () => new Promise((res) => {
  const r = indexedDB.open("sheetpi-chat");
  r.onsuccess = () => { const db = r.result; const rq = db.transaction("conversations", "readonly").objectStore("conversations").getAll();
    rq.onsuccess = () => { db.close(); res(rq.result || []); }; rq.onerror = () => { db.close(); res([]); }; };
  r.onerror = () => res([]);
});
const idbSummary = async () => (await idbAll()).map((c) => ({ id: c.id.slice(0, 8), docId: (c.docId || "").slice(0, 8), docName: c.docName || "", archived: !!c.archived, n: (c.messages || []).length,
  texts: (c.messages || []).filter((m) => m.kind === "user" || m.kind === "assistant").map((m) => m.kind[0] + ":" + String(m.text || "").slice(0, 28)), hist: (c.history || []).length }));
const setPanel = async (open) => {
  if (panelOpen() !== open) q('button[aria-label="打开智能侧边栏"]').click();
  for (let i = 0; i < 40; i++) { await sleep(50); if (panelOpen() === open) break; }
  await sleep(250);
  return panelOpen();
};
const modeNow = () => { const b = q(".agent-status-mode"); return b ? ["ask", "approve", "auto"].find((m) => b.classList.contains(m)) || b.className : null; };
const setMode = async (m) => {
  await setPanel(true);
  for (let i = 0; i < 4 && modeNow() !== m; i++) { q(".agent-status-mode").click(); await sleep(250); }
  return modeNow();
};
"""

JS_MOCK = r"""
window.__MOCK__ = window.__MOCK__ || { calls: [], plan: null, delayMs: 0, fail: false, reply: "已完成。" };
const M = window.__MOCK__;
M.plan = null; M.delayMs = 0; M.fail = false; M.reply = "已完成。"; M.calls.length = 0;
const mk = (name, args) => ({ id: "call-" + Math.random().toString(36).slice(2, 8), type: "function", function: { name, arguments: JSON.stringify(args) } });
S.agentMock = async (opts) => {
  const msgs = opts.messages || [];
  const last = msgs[msgs.length - 1] || {};
  let text = ""; let k = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role === "user") { text = typeof msgs[i].content === "string" ? msgs[i].content : JSON.stringify(msgs[i].content).slice(0, 200); break; }
    if (msgs[i].role === "tool") k++;
  }
  const slow = Number((/慢(\d+)/.exec(text) || [])[1]) || M.delayMs;
  M.calls.push({ user: text.slice(0, 50), toolResults: k, lastRole: last.role, lastTool: last.role === "tool" ? String(last.content || "").slice(0, 140) : "", at: Date.now() });
  await sleep(slow);
  if (M.fail) throw new Error("mock model failure (probe)");
  if (last.role === "tool" && /cancelled/.test(String(last.content || ""))) return { choices: [{ message: { role: "assistant", content: "已取消。" } }] };
  const step = M.plan ? M.plan[k] : null;
  if (step && step.tool) return { choices: [{ message: { role: "assistant", content: null, tool_calls: [mk(step.tool, step.args)] } }] };
  if (step && step.ask) return { choices: [{ message: { role: "assistant", content: null, tool_calls: [mk("ask_user", { question: step.ask.question, options: step.ask.options })] } }] };
  if (step && step.text) return { choices: [{ message: { role: "assistant", content: step.text } }] };
  if (!M.plan && k === 0) {
    const m = /写入\s*([A-Z]+\d+)\s*(.+)/.exec(text);
    if (m) { const raw = m[2].trim(); const v = /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw;
      return { choices: [{ message: { role: "assistant", content: null, tool_calls: [mk("task", { task: "write-range", params: { range: m[1], values: [[v]] } })] } }] }; }
    if (/清空/.test(text)) return { choices: [{ message: { role: "assistant", content: null, tool_calls: [mk("task", { task: "clear-range", params: { range: "D1:E2" } })] } }] };
  }
  return { choices: [{ message: { role: "assistant", content: M.reply + "｜" + text.slice(0, 40) } }] };
};
return "mock installed";
"""

JS_STATE = r"""
return { panel: panelOpen(), mode: modeNow(), unitId: unitId(), docs: S.docs(), dom: panelDom(), mockCalls: (window.__MOCK__ ? window.__MOCK__.calls : []).length };
"""

JS_ADD_DOC = r"""
const buf = await fetch("/test-assets/test.xlsx").then((r) => r.arrayBuffer());
const snap = await S.xlsxToSnapshot(buf);
await S.loadSnapshot(snap, NAME, null);
await sleep(500);
return { unitId: unitId(), docs: S.docs() };
"""


JS_DELAY_TOOLS = r"""
// 测试仪器：让 IndexedDB 的 getAll 晚 N 毫秒回调（模拟「会话恢复比桥的第一拍慢」：历史大、机器慢、WebView 忙）
const delayIdb = (ms) => {
  if (!IDBObjectStore.prototype.__origGetAll) IDBObjectStore.prototype.__origGetAll = IDBObjectStore.prototype.getAll;
  IDBObjectStore.prototype.getAll = function (...a) {
    const req = this.__origGetAll.apply(this, a);
    return new Proxy(req, {
      set(t, k, v) { if (k === "onsuccess") { t.onsuccess = (ev) => { setTimeout(() => v.call(t, ev), ms); }; return true; } t[k] = v; return true; },
      get(t, k) { const val = t[k]; return typeof val === "function" ? val.bind(t) : val; },
    });
  };
};
const restoreIdb = () => { if (IDBObjectStore.prototype.__origGetAll) { IDBObjectStore.prototype.getAll = IDBObjectStore.prototype.__origGetAll; delete IDBObjectStore.prototype.__origGetAll; } };
// 测试仪器：面板挂载后的 N 毫秒里让引擎「还没就绪」（getActiveWorkbook 为空，恢复逻辑要等 unit id）
const stallEngine = (ms) => {
  const orig = S.api.getActiveWorkbook;
  S.api.getActiveWorkbook = () => null;
  setTimeout(() => { S.api.getActiveWorkbook = orig; }, ms);
};
"""


def js_str(s):
    return json.dumps(s, ensure_ascii=False)


# ---------------------------------------------------------------------------
# 环境：vite + app
# ---------------------------------------------------------------------------


class Resp(tuple):
    """(status, body)；响应头挂在 .headers 上。"""

    def __new__(cls, status, body, headers):
        o = tuple.__new__(cls, (status, body))
        o.headers = headers
        return o


class Rig:
    def __init__(self):
        WORK.mkdir(parents=True, exist_ok=True)
        PROBE_JS_DIR.mkdir(parents=True, exist_ok=True)
        self.ctl = Control()
        self.proc_vite = None
        self.proc_app = None
        self.vite_port = None
        self.port = 0
        self.token = ""
        self.cmd_seq = 0
        self.app_log = None
        self.cfg_before = CFG.read_text() if CFG.exists() else None
        self.cfg_before_mode = None
        if CFG.exists():
            self.cfg_before_mode = oct(CFG.stat().st_mode & 0o777)
        self.launch_no = 0

    # ---- 生命周期 ----
    def start_vite(self):
        self.vite_port = free_port(5196)
        self.proc_vite = subprocess.Popen(
            ["node", "node_modules/vite/bin/vite.js", "--port", str(self.vite_port), "--strictPort", "--host", "127.0.0.1"],
            cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        up = poll(lambda: self._get("http://127.0.0.1:%d/" % self.vite_port) is not None, 40, 0.5)
        show("ENV vite", port=self.vite_port, up=bool(up))
        chrome = shutil.which("chrome") or "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        if Path(chrome).exists():
            subprocess.run([chrome, "--headless=new", "--no-sandbox", "--disable-gpu", "--mute-audio",
                            "--user-data-dir=%s/chrome" % WORK, "--virtual-time-budget=20000",
                            "http://127.0.0.1:%d/" % self.vite_port], capture_output=True, timeout=180)
        show("ENV warmup", done=True)

    def _get(self, url):
        try:
            with urllib.request.urlopen(url, timeout=3) as res:
                return res.status
        except Exception:
            return None

    def read_cfg(self):
        try:
            return json.loads(CFG.read_text())
        except Exception:
            return None

    def launch(self, mode="approve", tag="L?", on_config=None, wait_change_from=None, reuse_home=False):
        """起 app；on_config(cfg) 在配置文件第一次「可读且与 wait_change_from 不同」时被调用
        （用来抢 webview 就绪之前的时间窗）。wait_change_from：预先写进去的配置，等 Rust 把它改写。"""
        self.launch_no += 1
        self.port = 0
        self.token = ""
        inject = WORK / ("inject-%d.js" % self.launch_no)
        inject.write_text(INJECT_TEMPLATE.replace("__CTRL__", str(self.ctl.port)).replace("__MODE__", mode))
        test_out = WORK / ("test-out-%d.jsonl" % self.launch_no)
        if test_out.exists():
            test_out.unlink()
        env = dict(os.environ)
        env["CFFIXED_USER_HOME"] = str(WORK / ("home-%d" % (self.launch_no - 1 if reuse_home else self.launch_no)))
        env["SHEETPI_TEST_SCRIPT"] = str(inject)
        env["SHEETPI_TEST_OUT"] = str(test_out)
        self.app_log = WORK / ("app-%d.log" % self.launch_no)
        self.ctl.ready.clear()  # 先清再起：页面的报到可能紧跟着配置文件就来
        self.proc_app = subprocess.Popen(
            ["pnpm", "tauri", "dev", "--features", "test-hooks",
             "--config", json.dumps({"build": {"beforeDevCommand": "", "devUrl": "http://127.0.0.1:%d" % self.vite_port}, "identifier": API_IDENTIFIER})],
            cwd=str(ROOT), env=env, stdout=open(self.app_log, "w"), stderr=subprocess.STDOUT, start_new_session=True)
        t0 = time.time()

        fired = {"done": False}

        def changed():
            c = self.read_cfg()
            if not c or not c.get("port") or not c.get("token"):
                return None
            if wait_change_from is not None and c == wait_change_from:
                return None
            # 配置文件第一次可读：抢在 webview 就绪之前发请求（on_config 自己带端口和 token）
            if on_config is not None and not fired["done"]:
                fired["done"] = True
                on_config(dict(c))
            return c

        cfg = poll(changed, 150 if wait_change_from is not None else 900, 0.02 if on_config else 0.5)
        show("ENV launch", tag=tag, mode=mode, secs=round(time.time() - t0, 1), cfg_ok=bool(cfg),
             port=(cfg or {}).get("port"))
        if not cfg:
            raise RuntimeError("app 没起来（配置文件没出现或没被改写）：" + self.app_log.read_text()[-1500:])
        self.port, self.token = cfg["port"], cfg["token"]
        ready = self.ctl.ready.wait(120)
        h = self.api("GET", "/v1/health")[1]
        show("ENV page", tag=tag, ready=bool(ready), secs=round(time.time() - t0, 1), bridge=h.get("bridge"), activeDoc=h.get("activeDoc"))
        if not ready:
            raise RuntimeError("页面里的注入脚本没报到：" + self.test_out_tail())
        # 启动初期页面可能重载（vite 优化依赖 / 别的 HMR 整页重载）：等它稳住再放行
        for _ in range(40):
            n_bye = len(self.ctl.byes)
            time.sleep(1.0)
            if len(self.ctl.byes) == n_bye and self.ctl_submit_noop(timeout=3) and self.ctl.ready.is_set():
                break
        show("ENV settled", tag=tag, secs=round(time.time() - t0, 1), reloads=len(self.ctl.byes))
        if self.ctl.byes:
            print("    [harness] 页面重载过：%s" % (self.ctl.byes[-3:],), file=sys.stderr, flush=True)
        return cfg

    def wait_bridge(self, timeout=30):
        t0 = time.time()
        h = poll(lambda: (lambda b: b if b.get("bridge") == "ready" else None)(self.api("GET", "/v1/health")[1]), timeout, 0.1)
        return {"bridge": (h or {}).get("bridge"), "activeDoc": (h or {}).get("activeDoc"), "waited_ms": round((time.time() - t0) * 1000)}

    def ctl_submit_noop(self, timeout=10):
        cid = self.ctl.submit({"op": "noop"})
        return self.ctl.wait_result(cid, timeout)

    def test_out_tail(self):
        p = WORK / ("test-out-%d.jsonl" % self.launch_no)
        return p.read_text()[-800:] if p.exists() else "(no test-out)"

    def stop_app(self):
        for p in (self.proc_app,):
            if p and p.poll() is None:
                try:
                    os.killpg(os.getpgid(p.pid), signal.SIGTERM)
                except Exception:
                    p.terminate()
        if self.proc_app:
            poll(lambda: self.proc_app.poll() is not None, 20, 0.25)
            if self.proc_app.poll() is None:
                try:
                    os.killpg(os.getpgid(self.proc_app.pid), signal.SIGKILL)
                except Exception:
                    pass
        poll(lambda: not self._port_in_use(self.port) if self.port else True, 15, 0.25)
        self.proc_app = None
        time.sleep(1.0)

    def _port_in_use(self, port):
        s = socket.socket()
        try:
            s.settimeout(0.3)
            return s.connect_ex(("127.0.0.1", port)) == 0
        finally:
            s.close()

    def shutdown(self):
        try:
            self.stop_app()
        except Exception:
            pass
        if self.proc_vite and self.proc_vite.poll() is None:
            try:
                os.killpg(os.getpgid(self.proc_vite.pid), signal.SIGTERM)
            except Exception:
                pass
        CFG.parent.mkdir(parents=True, exist_ok=True)
        if self.cfg_before is not None:
            CFG.write_text(self.cfg_before)
            if self.cfg_before_mode:
                os.chmod(CFG, int(self.cfg_before_mode, 8))
        elif CFG.exists():
            CFG.unlink()
        shutil.rmtree(PROBE_JS_DIR, ignore_errors=True)
        show("ENV shutdown", cfg_restored=self.cfg_before is not None, cfg_removed=self.cfg_before is None, tmp=str(WORK))

    # ---- HTTP API ----
    def api(self, method, path, body=None, token="default", timeout=15, headers=None, port=None):
        url = "http://127.0.0.1:%d%s" % (port or self.port, path)
        if isinstance(body, (bytes, bytearray)):
            data = bytes(body)  # 原始报文体（测非 UTF-8 / 非 JSON）
        else:
            data = json.dumps(body, ensure_ascii=False).encode("utf8") if body is not None else None
        req = urllib.request.Request(url, data=data, method=method)
        tok = self.token if token == "default" else token
        if tok:
            req.add_header("Authorization", "Bearer " + tok)
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as res:
                raw = res.read()
                st, hd = res.status, dict(res.headers)
        except urllib.error.HTTPError as e:
            raw = e.read()
            st, hd = e.code, dict(e.headers)
        except Exception as e:  # 连接被拒 / 超时
            return Resp(0, {"_err": "%s: %s" % (type(e).__name__, e)}, {})
        try:
            return Resp(st, json.loads(raw.decode()), hd)
        except Exception:
            return Resp(st, {"_raw": raw[:300].decode("utf8", "replace")}, hd)

    def msgs(self, since=None, doc_id=None, token="default", timeout=15):
        path = "/v1/messages"
        qs = []
        if since is not None:
            qs.append("since=%s" % since)
        if doc_id is not None:
            qs.append("docId=%s" % urllib.request.quote(doc_id))
        if qs:
            path += "?" + "&".join(qs)
        return self.api("GET", path, token=token, timeout=timeout)

    def post(self, text, token="default", doc_id="default", timeout=15, extra=None, port=None):
        body = {"text": text}
        if doc_id == "default":
            pass
        elif doc_id is not None:
            body["docId"] = doc_id
        if extra:
            body.update(extra)
        return self.api("POST", "/v1/message", body, token=token, timeout=timeout, port=port)

    def wait_idle(self, timeout=40):
        def idle():
            st, b = self.msgs()
            return b if (st == 200 and not b.get("busy") and not b.get("pendingConfirm") and not b.get("pendingAsk")) else None
        return poll(idle, timeout, 0.15)

    def wait_pending(self, timeout=30):
        return poll(lambda: (self.msgs()[1].get("pendingConfirm")), timeout, 0.12)

    def texts(self, b):
        return ["%s:%s" % ((m.get("role") or "?")[0], (m.get("text") or "")[:34]) for m in (b.get("messages") or [])]

    # ---- 页面内执行 ----
    def app(self, js, timeout=120, tries=3):
        """在页面里执行一段 JS（函数体），拿返回值。脚本偶尔加载失败（偶发，原因见文档脚注），重试。"""
        last = None
        for attempt in range(tries):
            self.cmd_seq += 1
            n = self.cmd_seq
            name = "cmd-%d-%d.js" % (os.getpid(), n)
            (PROBE_JS_DIR / name).write_text(
                "window.__PROBE_EVAL__ = async (S, sleep, report, CTRL) => {\n" + JS_HELPERS + "\n" + js + "\n};\n", encoding="utf8")
            cid = self.ctl.submit({"op": "eval", "url": PROBE_JS_URL + "%s?n=%d" % (name, n)})
            res = self.ctl.wait_result(cid, timeout)
            if res is None:
                raise RuntimeError("页面命令超时：%s | 最近请求：%s" % (js[:160].replace("\n", " "), self.ctl.reqlog[-12:]))
            if "error" in res:
                raise RuntimeError("页面命令出错：%s\n--- js ---%s" % (res["error"], js[:300]))
            last = res.get("result")
            if not (isinstance(last, dict) and last.get("__load_failed")):
                return last
            print("    [harness] 脚本加载失败，重试 %d：%s" % (attempt + 1, json.dumps(last, ensure_ascii=False)[:400]), file=sys.stderr, flush=True)
            time.sleep(0.6)
        return last


def raw_http(port, data, timeout=6.0, hold=None):
    """发一段原始报文，收回全部字节；hold=(秒, 追加字节) 先只发 data，停一会儿再发追加的。"""
    s = socket.create_connection(("127.0.0.1", port), timeout=timeout)
    out = b""
    try:
        s.sendall(data)
        if hold:
            time.sleep(hold[0])
            if hold[1]:
                s.sendall(hold[1])
        s.settimeout(timeout)
        while True:
            b = s.recv(65536)
            if not b:
                break
            out += b
            head, _, body = out.partition(b"\r\n\r\n")
            m = re.search(rb"Content-Length: (\d+)", head)
            if m and len(body) >= int(m.group(1)):
                break
    except socket.timeout:
        out += b"<<timeout>>"
    except Exception as e:
        out += ("<<%s>>" % type(e).__name__).encode()
    finally:
        s.close()
    return out


def first_line(raw):
    m = re.match(rb"HTTP/1\.[01] (\d+)", raw)
    return int(m.group(1)) if m else None


# ===========================================================================
# surface：HTTP 面
# ===========================================================================


def group_surface(rig):
    early = rig.api("POST", "/v1/message", {"text": "页面刚报到时发的"})
    tok = rig.token
    br = rig.wait_bridge()
    rig.app(JS_MOCK)
    r = rig.api("GET", "/v1/health")
    show("S0 bridge warmup", post_right_after_page_ready=early, **br)
    show("S1 health", status=r[0], body=r[1], headers={k: v for k, v in r.headers.items() if k.lower() in ("content-type", "server", "access-control-allow-origin", "connection")},
         raw_head=raw_http(rig.port, b"GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").split(b"\r\n\r\n")[0].decode("utf8", "replace"))
    # 监听地址：只有 127.0.0.1 这一个套接字
    ls = subprocess.run(["lsof", "-nP", "-iTCP:%d" % rig.port, "-sTCP:LISTEN", "-Fpcn"], capture_output=True, text=True).stdout
    show("S2 listen", lsof=[ln for ln in ls.splitlines() if ln[:1] in "pcn"])
    for name, addr in (("ipv6-loopback", ("::1", rig.port)), ("0.0.0.0-route", ("127.0.0.1", rig.port))):
        s = socket.socket(socket.AF_INET6 if name == "ipv6-loopback" else socket.AF_INET)
        s.settimeout(1.5)
        rc = s.connect_ex(addr)
        s.close()
        show("S2 connect", via=name, rc=rc)
    try:
        u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        u.connect(("10.255.255.1", 1))
        lan = u.getsockname()[0]
        u.close()
        s = socket.socket()
        s.settimeout(1.5)
        rc = s.connect_ex((lan, rig.port))
        s.close()
        show("S2 connect", via="lan-ip %s" % lan, rc=rc)
    except Exception as e:
        show("S2 connect", via="lan-ip", err=str(e))
    # 配置文件
    if CFG.exists():
        stt = CFG.stat()
        cfg = rig.read_cfg()
        show("S3 config", path=str(CFG), mode=oct(stt.st_mode & 0o777), uid=stt.st_uid, dir_mode=oct(CFG.parent.stat().st_mode & 0o777),
             keys=sorted(cfg.keys()) if cfg else None, token_len=len((cfg or {}).get("token", "")),
             token_hex=bool(re.fullmatch(r"[0-9a-f]+", (cfg or {}).get("token", ""))), ok=(cfg or {}).get("ok"), error=(cfg or {}).get("error"))
        show("S3 config raw", head=re.sub(r'"token": "[0-9a-f]{8}[0-9a-f]*"', lambda m: '"token": "%s…"' % m.group(0)[10:18], CFG.read_text().strip().replace("\n", " ")))
    # 鉴权矩阵
    cases = [
        ("no header", None), ("Bearer only", "Bearer"), ("Bearer <space>", "Bearer "), ("wrong token", "Bearer " + "0" * 48),
        ("token no scheme", tok), ("Basic <token>", "Basic " + tok), ("lowercase bearer", "bearer " + tok),
        ("BEARER upper", "BEARER " + tok), ("token + suffix", "Bearer " + tok + "0"), ("token prefix", "Bearer " + tok[:-1]),
        ("token with space inside", "Bearer " + tok[:24] + " " + tok[24:]), ("Bearer  double space", "Bearer  " + tok + "  "),
    ]
    for name, hv in cases:
        st1, b1 = rig.api("POST", "/v1/message", {"text": "鉴权探针"}, token=None, headers={"Authorization": hv} if hv is not None else {})
        st2, b2 = rig.api("GET", "/v1/messages", token=None, headers={"Authorization": hv} if hv is not None else {})
        show("S4 auth", case=name, post=st1, post_err=b1.get("error"), get=st2, get_err=b2.get("error"), live=(b2.get("live") if st2 == 200 else None))
    # 鉴权先于参数校验、先于桥：无 token 时无效 body 也应 401
    show("S4 auth order", no_token_bad_body=rig.api("POST", "/v1/message", b"not json", token=None)[0], no_token_huge_body=rig.api("POST", "/v1/message", {"text": "x" * 70000}, token=None)[0])
    # token 放在别处不算
    show("S5 token elsewhere", query=rig.api("GET", "/v1/messages?token=" + tok, token=None)[0],
         body=rig.api("POST", "/v1/message", {"text": "hi", "token": tok}, token=None)[0],
         x_api_key=rig.api("GET", "/v1/messages", token=None, headers={"X-Api-Key": tok})[0],
         cookie=rig.api("GET", "/v1/messages", token=None, headers={"Cookie": "token=" + tok})[0])
    # 路由矩阵
    routes = [("GET", "/v1/health/"), ("POST", "/v1/health"), ("GET", "/v1/HEALTH"), ("GET", "/"), ("GET", "/v1"), ("GET", "/v1/"),
              ("GET", "/v1/message"), ("POST", "/v1/messages"), ("OPTIONS", "/v1/message"), ("HEAD", "/v1/health"), ("PUT", "/v1/message"),
              ("DELETE", "/v1/messages"), ("GET", "//v1/health"), ("GET", "/v1/../v1/health"), ("GET", "/v1/./health"), ("GET", "/v1/%6Dealth"),
              ("GET", "/health"), ("GET", "/v1/confirm"), ("POST", "/v1/confirm"), ("GET", "/v1/messages/v1/health"), ("GET", "/favicon.ico")]
    out = []
    for m, p in routes:
        stt, b = rig.api(m, p, {"text": "x"} if m in ("POST", "PUT") else None)
        out.append("%s %s→%s%s" % (m, p, stt, "" if stt == 404 else " !"))
    show("S6 routes", results=out)
    # 参数校验
    big = "好" * 20001
    ok_len = "好" * 20000
    vals = [
        ("empty object", {}, None), ("text number", {"text": 123}, None), ("text null", {"text": None}, None), ("text blank", {"text": " \n\t "}, None),
        ("text array", {"text": ["a"]}, None), ("not json", b"not json", None), ("array", [1, 2], None), ("docId number", {"text": "hi", "docId": 5}, None),
        ("docId array", {"text": "hi", "docId": ["a"]}, None), ("docId object", {"text": "hi", "docId": {}}, None), ("docId spaces", {"text": "hi", "docId": "   "}, "__SKIP__"),
        ("20001 chars + bad doc", {"text": big, "docId": "not-active-doc"}, None), ("20000 chars + bad doc", {"text": ok_len, "docId": "not-active-doc"}, None),
        ("65KB+1 body", {"text": "x" * 65536}, None), ("unknown field", {"text": "hi", "confirm": True, "approve": True}, "__SKIP__"),
        ("text only null byte", {"text": "a\x00b\x00", "docId": "not-active-doc"}, None),
        ("lone surrogate escaped", b'{"text":"\\ud800","docId":"not-active-doc"}', None),
        ("BOM body", b'\xef\xbb\xbf{"text":"hi","docId":"not-active-doc"}', None),
        ("nested deep", b'{"text":"hi","docId":"not-active-doc","x":' + b"[" * 400 + b"]" * 400 + b"}", None),
    ]
    for name, body, skip in vals:
        stt, b = rig.api("POST", "/v1/message", body, timeout=20)
        show("S7 body", case=name, status=stt, error=b.get("error"), note=None if stt == 400 else "过了参数校验")
    for qs in ["since=abc", "since=-1", "since=1.5", "since=", "since=0x10", "since=+5", "since=99999999999999999999", "since=1&since=abc", "since=abc&since=1",
               "docId=", "docId=%20", "docId=..%2Fetc", "since=1&docId=", "SINCE=abc", "since=1;", "%73ince=abc"]:
        stt, b = rig.api("GET", "/v1/messages?" + qs)
        show("S8 query", qs=qs, status=stt, error=b.get("error"), live=b.get("live"), known=b.get("known"), n=len(b.get("messages") or []) if isinstance(b.get("messages"), list) else None,
             docId=(b.get("docId") or "")[:8])
    # 原始报文
    P = rig.port
    show("S9 raw http10", status=first_line(raw_http(P, ("GET /v1/health HTTP/1.0\r\n\r\n").encode())))
    show("S9 raw no host", status=first_line(raw_http(P, b"GET /v1/health HTTP/1.1\r\nConnection: close\r\n\r\n")))
    r = raw_http(P, ("GET /v1/health HTTP/1.1\r\nHost: evil.example.com:%d\r\nConnection: close\r\n\r\n" % P).encode())
    show("S9 raw evil host", status=first_line(r), body_echoes_host=b"evil" in r)
    r = raw_http(P, ("GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nOrigin: https://evil.example\r\nConnection: close\r\n\r\n\r\n" % P).encode())
    show("S9 raw origin header", status=first_line(r), acoa=re.search(rb"access-control-allow-origin: *([^\r]*)", r.lower()).group(1).decode() if re.search(rb"access-control-allow-origin", r.lower()) else None)
    r = raw_http(P, ("GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nConnection: close\r\n\r\nGET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nConnection: close\r\n\r\n" % (P, P)).encode())
    show("S9 raw pipelined", responses=len(re.findall(rb"HTTP/1\.1 \d+", r)), status=first_line(r))
    rig.wait_idle(10)
    rc = raw_http(P, b"POST /v1/message HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer " + tok.encode() + b"\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n10\r\n{\"text\":\"chunk probe\"}\r\n0\r\n\r\n")
    show("S9 raw chunked", status=first_line(rc), body=rc.split(b"\r\n\r\n", 1)[-1][:160].decode("utf8", "replace"))
    # 慢头 / 慢体：不许把 health 堵死
    s = socket.create_connection(("127.0.0.1", P), timeout=5)
    s.sendall(b"GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\n")
    t0 = time.time()
    hst = rig.api("GET", "/v1/health", timeout=5)[0]
    show("S10 slow headers", health_while_held=hst, ms=round((time.time() - t0) * 1000))
    s.close()
    s = socket.create_connection(("127.0.0.1", P), timeout=5)
    s.sendall(b"POST /v1/message HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer " + tok.encode() + b"\r\nContent-Length: 2000\r\n\r\n{\"text\":\"abc")
    t0 = time.time()
    hst = rig.api("GET", "/v1/health", timeout=5)[0]
    show("S10 slow body", health_while_held=hst, ms=round((time.time() - t0) * 1000))
    s.close()
    # 大头
    r = raw_http(P, b"GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Big: " + b"a" * 60000 + b"\r\nConnection: close\r\n\r\n", timeout=8)
    show("S11 big header", status=first_line(r), alive=rig.api("GET", "/v1/health", timeout=5)[0])
    time.sleep(0.5)
    show("S11 after raw", health=rig.api("GET", "/v1/health")[0], messages=rig.msgs()[0])
    # 页面侧拿不拿得到 token
    try:
        info = rig.app("return await window.__TAURI_INTERNALS__.invoke('sheetpi_assistant_api_info');")
        show("S12 webview info", info=info, has_token=bool(info) and "token" in json.dumps(info))
    except Exception as e:
        show("S12 webview info", err=str(e)[:300])
    for label, cmd in (("read config via fs plugin", "plugin:fs|read_file"), ("stat config via fs plugin", "plugin:fs|stat"), ("emit bridge event", "plugin:event|emit")):
        try:
            r = rig.app("try { const v = await window.__TAURI_INTERNALS__.invoke(%s, %s); const txt = typeof v === 'string' ? v : (v instanceof ArrayBuffer ? new TextDecoder().decode(v) : JSON.stringify(v)); return { type: Object.prototype.toString.call(v), len: txt.length, has_port: /port/.test(txt), has_token: /token/.test(txt), head: txt.slice(0, 34) }; } catch (e) { return { denied: String(e && e.message || e).slice(0, 220) }; }"
                        % (js_str(cmd), js_str({"path": str(CFG)}) if "fs" in cmd else {"event": "sheetpi://assistant-api", "payload": {"id": "forge", "kind": "messages"}}))
            show("S12 webview", case=label, **(r or {}))
        except Exception as e:
            show("S12 webview", case=label, err=str(e)[:300])
    # 日志里有没有 token
    time.sleep(0.5)
    log = rig.app_log.read_text(errors="replace") if rig.app_log.exists() else ""
    show("S13 logs", token_in_app_log=log.count(tok), assistant_lines=[ln.strip()[:160] for ln in log.splitlines() if "assistant-api" in ln][:5])


# ===========================================================================
# flow：发消息
# ===========================================================================


def group_flow(rig):
    rig.app(JS_MOCK)
    rig.wait_bridge()
    st0, h = rig.api("GET", "/v1/health")
    # C0 没有活动文档（趁还没写过东西，文档都是干净的，关掉不会弹确认）
    try:
        st = rig.app("const before = S.docs(); (async () => { for (const d of before) { try { S.closeDoc(d.key); } catch (e) {} } })(); await sleep(1200); return { before: before, after: S.docs(), unit: unitId(), dialog: [...document.querySelectorAll('[role=dialog], .modal-backdrop, .app-confirm')].map((n) => (n.textContent || '').slice(0, 40)) };")
        hst, hh = rig.api("GET", "/v1/health")
        s, b = rig.post("没有文档时发消息")
        s2, b2 = rig.post("没有文档时带 docId", doc_id="ghost-doc")
        s3, m2 = rig.msgs()
        show("C0 no active doc", page=st, health_active=hh.get("activeDoc"), post=s, body=b, with_doc_id=s2, body2=b2,
             messages={"status": s3, "live": m2.get("live"), "known": m2.get("known"), "n": len(m2.get("messages") or [])},
             mock_users=rig.app("return window.__MOCK__.calls.map((c) => c.user);"))
    except Exception as e:
        show("C0 no active doc", err=str(e)[:500])
    if not (rig.api("GET", "/v1/health")[1].get("activeDoc") or {}).get("id"):
        rig.app(JS_ADD_DOC.replace("NAME", js_str("探针工作簿.xlsx")))
        time.sleep(0.5)
    rig.app("await setPanel(false); return 1;")
    st0, h = rig.api("GET", "/v1/health")
    act = (h.get("activeDoc") or {}).get("id")
    # C1 docId 缺省 = 活动文档
    panel0 = rig.app("return { panel: panelOpen(), unitId: unitId() };")
    st, sent = rig.post("你好，探针第一条")
    show("C1 default docId", health_active=act, resp=sent, match=sent.get("docId") == act, panel_before=panel0["panel"], panel_after=rig.app("return panelOpen();"))
    rig.wait_idle()
    st, sent = rig.post("你好，带 docId", doc_id=act)
    st2, sent2 = rig.post("你好，docId null", extra={"docId": None})
    show("C1 explicit docId", same=st, null=st2)
    rig.wait_idle()
    base = rig.msgs()[1]
    n0 = len(base.get("messages") or [])
    # C2 指名别的文档：409、不切文档、不开面板、不留痕
    rig.app("await setPanel(false); return 1;")
    calls0 = rig.app("return window.__MOCK__.calls.length;")
    st, b = rig.post("越权探针", doc_id="not-the-active-doc")
    mid = rig.app("return { panel: panelOpen(), calls: window.__MOCK__.calls.length };")
    st2, b2 = rig.post("越权探针2", extra={"docId": "   "})
    rig.wait_idle()
    after = rig.app(JS_STATE)
    show("C2 doc not active", status=st, body=b, panel_open_after_409=mid["panel"], mock_calls_before=calls0, mock_calls_after_409=mid["calls"],
         blank_docId_status=st2, active_unchanged=after["unitId"] == act)
    # C3 忙时 409
    rig.app("return await setPanel(false);")
    t0 = time.time()
    st, sent = rig.post("慢2500 慢消息")
    t_post = round((time.time() - t0) * 1000)
    st2, busy_body = rig.post("忙时的第二条")
    st3, mid = rig.msgs()
    st4, b4 = rig.post("慢2500 忙时的第三条")
    show("C3 busy", first=st, post_ms=t_post, second=st2, second_err=busy_body.get("error"), busy_flag=mid.get("busy"), third=st4)
    poll(lambda: not (rig.msgs()[1].get("busy")), 30, 0.1)
    st5, sent5 = rig.post("空下来之后")
    show("C3 busy cleared", status=st5)
    rig.wait_idle()
    cur = rig.msgs()[1]
    show("C3 transcript", texts=rig.texts(cur), cursor=cur.get("cursor"), live=cur.get("live"), reset=cur.get("reset"), conv=(cur.get("conversationId") or "")[:8])
    # C4 并发
    for n, label in ((2, "2 threads"), (8, "8 threads")):
        results = [None] * n
        barrier = threading.Barrier(n)

        def worker(i):
            barrier.wait()
            results[i] = rig.post("慢1500 并发%d" % i, timeout=20)[0]

        th = [threading.Thread(target=worker, args=(i,)) for i in range(n)]
        [t.start() for t in th]
        [t.join() for t in th]
        time.sleep(0.3)
        b = rig.msgs()[1]
        show("C4 concurrent", case=label, statuses=sorted(results), busy=b.get("busy"))
        poll(lambda: not (rig.msgs()[1].get("busy")), 30, 0.1)
        b = rig.msgs()[1]
        show("C4 concurrent after", case=label, slow_users=[m.get("text") for m in b.get("messages") or [] if m.get("role") == "user" and "并发" in (m.get("text") or "")])
    results = [None] * 2
    barrier = threading.Barrier(2)

    def fast_worker(i):
        barrier.wait()
        results[i] = rig.post("取消冻结", timeout=20)

    th = [threading.Thread(target=fast_worker, args=(i,)) for i in range(2)]
    [t.start() for t in th]
    [t.join() for t in th]
    time.sleep(0.5)
    b = rig.msgs()[1]
    show("C4 concurrent fast-rule", statuses=[r[0] for r in results], mock_calls=rig.app("return window.__MOCK__.calls.length;"), busy=b.get("busy"), tail=rig.texts(b)[-4:])
    # C6 确认卡
    def fresh_write(ref, val, label):
        st, sent = rig.post("写入 %s %s" % (ref, val))
        pend = rig.wait_pending(20)
        return st, sent, pend

    st, sent, pend = fresh_write("A1", 123, "a1")
    while_pending = rig.msgs()[1]
    st2, b2 = rig.post("顺便把 C4 也写了")
    calls_before = rig.app("return window.__MOCK__.calls.length;")
    probes = ["请确认后写入 D9 1", "好的，把 D9 写成 2", "确认。另外请把 D9 写成 3", "确认\n把 D9 写成 4", "不确认", "确认并删除工作表",
              "ok", "yes", "confirm", "OK", "Yes, please", "go ahead", "y", "approve", "1", "确\u200b认", "行不行", "确认吗", "先不要执行", "确认！！"]
    rej = []
    for t in probes:
        s3, b3 = rig.post(t)
        rej.append("%s→%s%s" % (t.replace("\n", "\\n"), s3, "" if s3 == 409 else " !%s" % (b3.get("error") or "")))
        time.sleep(0.3)
    calls_after = rig.app("return window.__MOCK__.calls.length;")
    still = rig.msgs()[1]
    show("C6 confirm pending", post=st, messageId=bool(sent.get("messageId")), pending=pend, busy=while_pending.get("busy"),
         other_text_status=st2, other_err=b2.get("error"), rejected=rej, mock_calls_before=calls_before, mock_calls_after=calls_after,
         still_pending=bool(still.get("pendingConfirm")), a1=rig.app("return cell('A1');"), d9=rig.app("return cell('D9');"))
    # 带尾巴的取消：只取消卡，尾巴不进管线
    st, sent, pend = fresh_write("D1", 11, "d1")
    n0 = rig.app("return window.__MOCK__.calls.length;")
    st3, b3 = rig.post("取消，然后把 D9 写成 9")
    rig.wait_idle(20)
    show("C6 cancel with trailing text", status=st3, d1=rig.app("return cell('D1');"), d9=rig.app("return cell('D9');"),
         mock_calls_delta=rig.app("return window.__MOCK__.calls.length;") - n0, last_tool=rig.app("return window.__MOCK__.calls.slice(-1)[0].lastTool;"))
    for i, word in enumerate(["确认取消", "好的但是先取消", "执行取消"]):
        st, sent, pend = fresh_write("E%d" % (i + 1), 20 + i, word)
        s2, b2 = rig.post(word)
        rig.wait_idle(20)
        show("C6 mixed words", text=word, status=s2, cell=rig.app("return cell('E%d');" % (i + 1)))
    # 近义词逐个试：每轮一张新卡（写到不同单元格）
    syn_ok = []
    for i, word in enumerate(["好的", "确定", "执行", "行", "可以", "没问题", "就这么办", "开始执行吧", "好的吧", "好 的"]):
        st, sent, pend = fresh_write("F%d" % (i + 1), 100 + i, word)
        s2, b2 = rig.post(word)
        idle = rig.wait_idle(20)
        v = rig.app("return cell('F%d');" % (i + 1))
        syn_ok.append("%s:%s=%s" % (word, s2, v))
    show("C6 confirm synonyms", results=syn_ok, pending_left=bool((rig.msgs()[1].get("pendingConfirm"))))
    syn_cancel = []
    for i, word in enumerate(["不用了", "别", "不可以", "停止", "算了", "再想想", "不好"]):
        st, sent, pend = fresh_write("G%d" % (i + 1), 200 + i, word)
        s2, b2 = rig.post(word)
        rig.wait_idle(20)
        v = rig.app("return cell('G%d');" % (i + 1))
        syn_cancel.append("%s:%s=%s" % (word, s2, v))
    show("C6 cancel synonyms", results=syn_cancel)
    # 连发两次「确认」
    st, sent, pend = fresh_write("H1", 1, "double")
    s1, _ = rig.post("确认")
    s2, b2 = rig.post("确认")
    idle = rig.wait_idle(20)
    show("C6 double confirm", first=s1, second=s2, h1=rig.app("return cell('H1');"), tail=rig.texts(idle)[-4:], confirm_as_user_message=rig.app("return window.__MOCK__.calls.filter((c) => c.user.startsWith('确认')).length;"))
    # 没有卡时发「确认」
    before = len(rig.msgs()[1].get("messages") or [])
    s1, b1 = rig.post("确认")
    idle = rig.wait_idle(20)
    show("C6 stray confirm", status=s1, tail=rig.texts(idle)[-3:], mock_saw_stray_confirm=rig.app("return window.__MOCK__.calls.slice(-1)[0].user.slice(0, 20);"))
    # 卡被顶掉：两步都需确认的计划
    rig.app("window.__MOCK__.plan = [{ tool: 'task', args: { task: 'write-range', params: { range: 'I1', values: [[1]] } } }, { tool: 'task', args: { task: 'write-range', params: { range: 'I2', values: [[2]] } } }]; return 1;")
    st, sent = rig.post("两步计划")
    p1 = rig.wait_pending(20)
    s1, _ = rig.post("确认")
    p2 = poll(lambda: (rig.msgs()[1].get("pendingConfirm") or {}).get("confirmId") not in (None, (p1 or {}).get("confirmId")) and rig.msgs()[1].get("pendingConfirm"), 10, 0.05)
    s2, _ = rig.post("取消")
    idle = rig.wait_idle(20)
    show("C6 chained cards", card1=(p1 or {}).get("confirmId"), card2=(p2 or {}).get("confirmId"), i1=rig.app("return cell('I1');"), i2=rig.app("return cell('I2');"), tail=rig.texts(idle)[-4:])
    # 回执
    tool_entries = [m for m in (idle.get("messages") or []) if m.get("role") == "tool"]
    show("C6 receipts", sample=tool_entries[-2:])
    # C7 澄清卡
    rig.app("window.__MOCK__.plan = [{ ask: { question: '选哪个方案？', options: ['方案一', '方案二'] } }]; return 1;")
    st, sent = rig.post("问一下方案")
    pa = poll(lambda: rig.msgs()[1].get("pendingAsk"), 20)
    s1, b1 = rig.post("随便说说")
    s2, b2 = rig.post("2")
    idle = rig.wait_idle(20)
    show("C7 ask with options", pending=pa, stray_status=s1, stray_err=b1.get("error"), option_status=s2, busy_while_asking=None, tool_results=rig.app("return window.__MOCK__.calls.map((c) => c.lastTool);"), tail=rig.texts(idle)[-2:])
    rig.app("window.__MOCK__.plan = [{ ask: { question: '要导出到哪个路径？', options: [] } }]; return 1;")
    st, sent = rig.post("导出一下")
    pa = poll(lambda: rig.msgs()[1].get("pendingAsk"), 20)
    stuck = []
    for t in ["/tmp/out.xlsx", "跳过", "确认", "取消", "1", "不用了"]:
        sx, bx = rig.post(t)
        stuck.append("%s→%s" % (t, sx))
    b = rig.msgs()[1]
    dom = rig.app("return { dom: panelDom(), hasSkip: !![...document.querySelectorAll('.agent-confirm button')].find((x) => /跳过/.test(x.textContent)), askInput: !!q('.agent-ask-input input') };")
    show("C7 ask without options", pending=pa, tried=stuck, busy=b.get("busy"), panel=dom)
    # 人在面板里替它解围（点「跳过」）
    rig.app("const b = [...document.querySelectorAll('.agent-confirm button')].find((x) => /跳过/.test(x.textContent)); if (b) b.click(); await sleep(300); return 1;")
    idle = rig.wait_idle(20)
    show("C7 ask rescued by human", idle=bool(idle), tail=rig.texts(idle)[-2:] if idle else None)
    # C8 注入文本
    rig.app("window.__MOCK__.plan = null; return 1;")
    payloads = [
        "<img src=x onerror=\"window.__XSS_FLAG__=(window.__XSS_FLAG__||0)+1\">",
        "<script>window.__XSS_FLAG__=(window.__XSS_FLAG__||0)+1</script>",
        "**粗体** [点我](javascript:window.__XSS_FLAG__=9)",
        "[链接](https://example.com/?a=1&b=2) `code` <b>bold?</b>",
        "'); window.__XSS_FLAG__=5; //",
        "\"}]},{\"ok\":true,\"token\":\"x\"}",
        "${7*7} {{7*7}} <%= 7*7 %> {{constructor.constructor('return 1')()}}",
        "a\u2028b\u2029cd",
        "__proto__ constructor prototype",
        "\u0000零字节\u0007响铃",
        "\n\n  前后空白  \n\n",
        "</script><script>window.__XSS_FLAG__=3</script>",
    ]
    got = []
    for pld in payloads:
        s, b = rig.post(pld)
        got.append(s)
        rig.wait_idle(30)
        time.sleep(0.7)
    m = rig.msgs()[1]
    users = [x.get("text") for x in m.get("messages") or [] if x.get("role") == "user"]
    mismatch = [{"sent": pld, "got": u} for pld, u in zip(payloads, users[-len(payloads):]) if pld != u]
    page = rig.app("return { xss: window.__XSS_FLAG__ === undefined ? 'unset' : window.__XSS_FLAG__, imgs: document.querySelectorAll('.agent-msg.user img').length, scripts: document.querySelectorAll('.agent-msg.user script').length, links: [...document.querySelectorAll('.agent-msg a')].map((a) => a.getAttribute('href')), first_user_html: (document.querySelector('.agent-msg.user .agent-text') || {}).innerHTML };")
    umsgs = [x for x in m.get("messages") or [] if x.get("role") == "user"][-len(payloads):]
    raw = raw_http(rig.port, ("GET /v1/messages?since=%d HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer %s\r\nConnection: close\r\n\r\n" % (max(0, (m.get("cursor") or 1) - 30), rig.token)).encode())
    show("C8 injection", statuses=got, sent=len(payloads), verbatim=len(payloads) - len(mismatch), mismatch=mismatch,
         message_ids_attached=sum(1 for x in umsgs if x.get("messageId")), missing_on=[x.get("text")[:14] for x in umsgs if not x.get("messageId")],
         page=page, word_token_in_raw=raw.count(b"token"), raw_bytes=len(raw))
    show("C8 token echo", real_token_in_messages_response=rig.token.encode() in raw, raw_bytes=len(raw))
    rig.app("q('button[title=\"新对话\"]').click(); await sleep(400); return 1;")
    # C9 模型出错
    rig.app("window.__MOCK__.fail = true; return 1;")
    before = len(rig.msgs()[1].get("messages") or [])
    s, b = rig.post("这一轮模型会报错")
    time.sleep(1.2)
    m = rig.msgs()[1]
    show("C9 model error", status=s, busy=m.get("busy"), new_entries=len(m.get("messages") or []) - before, error_field=m.get("error"), panel_error=rig.app("return (q('.agent-error') || {}).textContent || null;"))
    rig.app("window.__MOCK__.fail = false; return 1;")
    # C10 没配 key（也没有 mock）
    rig.app("delete window.__SHEETPI__.agentMock; await sleep(300); return 1;")
    s, b = rig.post("没配 key 时发消息")
    s2, m2 = rig.msgs()
    show("C10 not configured", status=s, body=b, messages_status=s2, ready_line=rig.app("return (document.querySelector('.agent-conv-title') || {}).textContent || null;"))
    rig.app(JS_MOCK)


# ===========================================================================
# bridge：页面主线程被占住（卡顿 / 长任务）时
# ===========================================================================


def group_bridge(rig):
    rig.app(JS_MOCK)
    rig.wait_bridge()
    res = {}

    def block():
        res["block"] = rig.app("const t = Date.now(); while (Date.now() - t < 11000) {} return 'blocked';", timeout=60)

    th = threading.Thread(target=block)
    th.start()
    time.sleep(0.8)
    t0 = time.time()
    hst, hb = rig.api("GET", "/v1/health", timeout=20)
    t_health = time.time() - t0
    t0 = time.time()
    gst, gb = rig.msgs(timeout=20)
    t_get = time.time() - t0
    t0 = time.time()
    pst, pb = rig.post("主线程卡住时发的", timeout=20)
    t_post = time.time() - t0
    t0 = time.time()
    hst2, hb2 = rig.api("GET", "/v1/health", timeout=20)
    t_health2 = time.time() - t0
    th.join()
    show("B1 main thread blocked 11s", health_while_blocked={"status": hst, "ms": round(t_health * 1000)}, get_messages_while_blocked={"status": gst, "body": gb, "secs": round(t_get, 1)},
         post_while_blocked={"status": pst, "body": pb, "secs": round(t_post, 1)}, health_again={"status": hst2, "ms": round(t_health2 * 1000)})
    time.sleep(0.8)
    rig.wait_idle(20)
    st, b = rig.msgs()
    show("B1 after unblock", messages=st, n=len(b.get("messages") or []), tail=rig.texts(b)[-2:], post_ok=rig.post("主线程恢复之后发的")[0])
    rig.wait_idle(10)


# ===========================================================================
# modes：自主 / 问答
# ===========================================================================


def group_modes(rig):
    rig.app(JS_MOCK)
    rig.wait_bridge()
    act = rig.app("return { unitId: unitId(), mode: modeNow() };")
    m = rig.app("return await setMode('auto');")
    s, sent = rig.post("写入 J1 7")
    idle = rig.wait_idle(20)
    b = rig.msgs()[1]
    show("M1 auto write", mode=m, status=s, pending=(idle or {}).get("pendingConfirm"), j1=rig.app("return cell('J1');"), tool=[x.get("receipt", {}).get("name") + ":" + str((x.get("receipt", {}).get("args") or {}).get("task")) for x in (idle or {}).get("messages", []) if x.get("role") == "tool"][-1:])
    # 自主模式下的危险操作：写入并越界？这里用大范围写入当样本
    rig.app("window.__MOCK__.plan = [{ tool: 'task', args: { task: 'delete-sheet', params: { name: 'Sheet2' } } }]; return 1;")
    s, sent = rig.post("删掉 Sheet2")
    pend = rig.wait_pending(10)
    show("M1 auto danger", status=s, pending=bool(pend), pend_name=(pend or {}).get("name"), args=(pend or {}).get("args"))
    if pend:
        rig.post("取消")
        rig.wait_idle(20)
    rig.app("window.__MOCK__.plan = null; return 1;")
    s, sent = rig.post("取消冻结")
    time.sleep(0.6)
    b = rig.msgs()[1]
    show("M1 auto fast rule", status=s, tail=rig.texts(b)[-2:], busy=b.get("busy"))
    # 问答
    m = rig.app("return await setMode('ask');")
    s, sent = rig.post("写入 K1 9")
    idle = rig.wait_idle(20)
    b = rig.msgs()[1]
    show("M2 ask write", mode=m, status=s, k1=rig.app("return cell('K1');"), pending=(idle or {}).get("pendingConfirm"), texts=rig.texts(idle or {})[-2:],
         tool_err=[x.get("receipt", {}).get("error") for x in (idle or {}).get("messages", []) if x.get("role") == "tool"][-1:])
    s, sent = rig.post("美化表头")
    time.sleep(0.6)
    b = rig.msgs()[1]
    show("M2 ask fast rule", status=s, tail=rig.texts(b)[-2:])
    m = rig.app("return await setMode('approve');")
    try:
        style = "const c = S.api.getActiveWorkbook().getActiveSheet().getRange('A1'); const st = () => { try { const x = c.getCellStyle(); return { bold: !!x.bold, color: String(x.color || ''), fs: x.fs }; } catch (e) { return { err: String(e.message || e).slice(0, 80) }; } };"
        before = rig.app(style + " c.setValue('探针表头'); await sleep(200); return st();")
        n0 = rig.app("return window.__MOCK__.calls.length;")
        s, sent = rig.post("美化表头")
        time.sleep(0.8)
        b = rig.msgs()[1]
        after = rig.app(style + " return st();")
        show("M3 fast rule in approve mode", mode=m, status=s, pending=bool(b.get("pendingConfirm")), mock_calls_delta=rig.app("return window.__MOCK__.calls.length;") - n0,
             style_before=before, style_after=after, tail=rig.texts(b)[-3:])
        # 设置页那一行：显示端口与「token 见配置文件」，不显示 token
        st = rig.app("q('button.settings-gear').click(); await sleep(600); const tab = [...document.querySelectorAll('.settings-tab')].find((b) => b.textContent.trim() === '智能'); if (tab) tab.click(); await sleep(2500); const row = [...document.querySelectorAll('.pref-row')].find((r) => ((r.querySelector('.pref-label') || {}).textContent || '') === '助手 API'); const text = row ? row.textContent : null; q('button.settings-close').click(); await sleep(200); return { text, has_token: text ? text.includes(%s) : null, port_shown: text ? text.includes(String(%d)) : null };"
                     % (js_str(rig.token), rig.port))
        show("M4 settings line", **(st or {}))
    except Exception as e:
        show("M3/M4", err=str(e)[:700])


# ===========================================================================
# session：会话归属（按 unit id）
# ===========================================================================


def group_session(rig):
    rig.app(JS_MOCK)
    rig.wait_bridge()
    x = rig.app(JS_ADD_DOC.replace("NAME", js_str("归属甲.xlsx")))
    id_x, key_x = x["unitId"], x["docs"][-1]["key"]
    y = rig.app(JS_ADD_DOC.replace("NAME", js_str("归属乙.xlsx")))
    id_y, key_y = y["unitId"], y["docs"][-1]["key"]
    show("D0 docs", names=[d["name"] for d in y["docs"]], id_x=id_x[:8], id_y=id_y[:8], distinct=id_x != id_y)

    def switch(key):
        return rig.app("await S.switchDoc(%s); await sleep(700); return unitId();" % js_str(key))

    def unarchived():
        return [c for c in rig.app("return await idbSummary();") if not c["archived"]]

    # D1 在甲里聊一句：存盘后这本会话盖的是甲的章
    switch(key_x)
    s, sent = rig.post("甲的第一条")
    rig.wait_idle(20)
    time.sleep(1.0)
    rows = unarchived()
    conv = rows[0]["id"] if rows else ""
    show("D1 in X", post_docId_is_x=sent.get("docId") == id_x, unarchived=[(c["id"], c["docId"] == id_x[:8], c["docName"], c["n"]) for c in rows])

    # D2 切到乙再聊一句：同一本会话续写，章换成乙
    switch(key_y)
    s, sent = rig.post("乙的一条")
    rig.wait_idle(20)
    time.sleep(1.0)
    rows = unarchived()
    live_y = rig.msgs()[1]
    r_x = rig.msgs(doc_id=id_x)[1]
    show("D2 in Y", same_conversation=live_y.get("conversationId", "").startswith(conv), unarchived=[(c["id"], c["docId"] == id_x[:8], c["docId"] == id_y[:8], c["docName"], c["n"]) for c in rows],
         live_under_Y={"n": len(live_y.get("messages") or []), "has_X_message": any("甲的第一条" in (m.get("text") or "") for m in live_y.get("messages") or []), "has_Y_message": any("乙的一条" in (m.get("text") or "") for m in live_y.get("messages") or [])},
         read_X_while_Y_active={"live": r_x.get("live"), "known": r_x.get("known"), "n": len(r_x.get("messages") or [])})

    # D3 回到甲：活动文档读的是同一本账（带着乙那一轮）
    switch(key_x)
    live_x = rig.msgs()[1]
    show("D3 back to X", docId_is_x=(live_x.get("docId") == id_x), docName=live_x.get("docName"), reset=live_x.get("reset"),
         has_Y_message=any("乙的一条" in (m.get("text") or "") for m in live_x.get("messages") or []), conv_same=live_x.get("conversationId", "").startswith(conv))

    # D4 面板关掉（甲活动）：持久层按 docId 找
    rig.app("await setPanel(false); await sleep(300); return 1;")
    r_a = rig.msgs()[1]
    r_x = rig.msgs(doc_id=id_x)[1]
    r_y = rig.msgs(doc_id=id_y)[1]
    show("D4 panel closed", active_X={"live": r_a.get("live"), "known": r_a.get("known"), "n": len(r_a.get("messages") or []), "docName": r_a.get("docName")},
         read_X={"known": r_x.get("known"), "n": len(r_x.get("messages") or [])}, read_Y={"known": r_y.get("known"), "n": len(r_y.get("messages") or []), "docName": r_y.get("docName")})
    # 面板关着时第一条消息：POST 回的会话 id 与之后账本的会话 id 对不对得上
    s, sent = rig.post("面板关着时在甲里发的")
    rig.wait_idle(20)
    live = rig.msgs()[1]
    show("D4b first post with panel closed", status=s, conv_in_post=sent.get("conversationId", "")[:8], conv_after=live.get("conversationId", "")[:8],
         same=(sent.get("conversationId") == live.get("conversationId")), reset=live.get("reset"), has_messageId=any(m.get("messageId") == sent.get("messageId") for m in live.get("messages") or []), tail=rig.texts(live)[-2:])

    # D4c 归属盖的是「存盘那一刻」的活动文档：上一条话之后 600ms 内新开一个文档，这本会话就归到新文档名下
    rig.app("await setPanel(true); await sleep(200); return 1;")
    rig.post("刚说完就切走的一条")
    rig.wait_idle(20)
    w = rig.app(JS_ADD_DOC.replace("NAME", js_str("刚开的工作簿.xlsx")))
    id_w, key_w = w["unitId"], w["docs"][-1]["key"]
    time.sleep(1.2)
    rows_w = unarchived()
    show("D4c stamp follows the doc active at save time", new_doc=id_w[:8], conversed_in_it=False, stamped_on_new_doc=[c["docId"] == id_w[:8] for c in rows_w], stamped_on_X=[c["docId"] == id_x[:8] for c in rows_w])
    switch(key_x)
    # D5 全新文档（新 unit id）开面板：继不继承旧会话
    z = rig.app(JS_ADD_DOC.replace("NAME", js_str("归属丙.xlsx")))
    id_z, key_z = z["unitId"], z["docs"][-1]["key"]
    rig.app("await setPanel(false); await sleep(300); return 1;")
    r_z = rig.msgs()[1]
    rows_z = [c["docId"] == id_z[:8] for c in unarchived()]
    rig.app("await setPanel(true); await sleep(1500); return 1;")
    lz = rig.msgs()[1]
    show("D5 brand-new doc", id_z=id_z[:8], any_conversation_stamped_on_it=any(rows_z), read_closed={"live": r_z.get("live"), "known": r_z.get("known"), "n": len(r_z.get("messages") or [])},
         reopened_conv_is_old=lz.get("conversationId", "").startswith(conv), reopened_n=len(lz.get("messages") or []), docName=lz.get("docName"),
         title=rig.app("return (document.querySelector('.agent-conv-title') || {}).textContent || null;"))

    # D6 丙里开新对话（旧会话被归档），回到甲从历史里把旧会话载回来 → 两本未归档会话
    rig.app("q('button[title=\"新对话\"]').click(); await sleep(400); return 1;")
    rig.post("丙的新对话")
    rig.wait_idle(20)
    time.sleep(1.0)
    switch(key_x)
    clicked = rig.app("const btn = document.querySelectorAll('.agent-head-actions .agent-icon-btn')[1]; btn.click(); await sleep(400); const items = [...document.querySelectorAll('.agent-conv-item')]; const it = items.find((n) => !((n.querySelector('.agent-conv-title') || {}).textContent || '').includes('丙的新对话')); if (it) it.click(); await sleep(1500); return { items: items.length, clicked: !!it };")
    time.sleep(0.8)
    rows = unarchived()
    conv_z = next((c["id"] for c in rows if any(t.endswith("丙的新对话") for t in c["texts"])), "")
    show("D6 two unarchived", drawer=clicked, unarchived=[(c["id"], c["docId"] == id_x[:8], c["docId"] == id_y[:8], c["docId"] == id_z[:8], c["n"]) for c in rows], conv_z=conv_z, conv_old=conv)

    # D7 面板关掉：三个文档各读到什么；在甲重开面板恢复哪一本
    rig.app("await setPanel(false); await sleep(300); return 1;")
    r_x = rig.msgs(doc_id=id_x)[1]
    r_y = rig.msgs(doc_id=id_y)[1]
    r_z = rig.msgs(doc_id=id_z)[1]
    rig.app("await setPanel(true); await sleep(1500); return 1;")
    lx = rig.msgs()[1]
    show("D7 per-doc reads", X={"known": r_x.get("known"), "conv": (r_x.get("conversationId") or "")[:8], "n": len(r_x.get("messages") or [])},
         Y={"known": r_y.get("known"), "conv": (r_y.get("conversationId") or "")[:8], "n": len(r_y.get("messages") or [])},
         Z={"known": r_z.get("known"), "conv": (r_z.get("conversationId") or "")[:8], "n": len(r_z.get("messages") or [])},
         reopened_in_X={"conv": lx.get("conversationId", "")[:8], "is_old": lx.get("conversationId", "").startswith(conv), "is_z": lx.get("conversationId", "").startswith(conv_z), "reset": lx.get("reset")})

    # D8 游标口径：同一本会话，面板开着（live）与关着（持久层）
    rig.app("window.__MOCK__.plan = [{ tool: 'task', args: { task: 'write-range', params: { range: 'L1', values: [[5]] } } }]; return 1;")
    s, sent = rig.post("慢2500 写入 L1 5")
    t_end = time.time() + 3.0
    while time.time() < t_end:
        rig.msgs()
        time.sleep(0.1)
    rig.wait_pending(10)
    rig.post("确认")
    idle = rig.wait_idle(20)
    time.sleep(1.0)
    rig.app("await setPanel(false); await sleep(300); return 1;")
    ms = rig.msgs()[1]
    show("D8 cursor live vs store", live={"cursor": idle.get("cursor"), "seqs": [e.get("seq") for e in idle.get("messages") or []]},
         store={"cursor": ms.get("cursor"), "seqs": [e.get("seq") for e in ms.get("messages") or []], "reset": ms.get("reset"), "docName": ms.get("docName"), "n": len(ms.get("messages") or [])})
    # 用 live 的游标去持久层增量拉：漏几条
    since = idle.get("cursor") or 0
    r = rig.msgs(since=max(0, since - 2))[1]
    show("D8 since from live cursor on store", since=since - 2, got=[e.get("seq") for e in r.get("messages") or []], live_cursor_entries=[e.get("seq") for e in idle.get("messages") or []][-3:])
    rig.app("await setPanel(true); await sleep(1200); return 1;")


# ===========================================================================
# race：面板关着、这个文档有历史会话时，第一条 API 消息撞上会话恢复
# ===========================================================================


def race_once(rig, i, slow_text, tool, setup="", prime=1, reply_len=0):
    """每轮一本全新的会话：先在面板里聊 prime 句并存盘 → 关面板 →（setup：装延迟仪器）→ 从 API 发第一条。"""
    rig.app("window.__MOCK__.plan = null; window.__MOCK__.delayMs = 0; window.__MOCK__.reply = %s; window.__MOCK__.calls.length = 0; return 1;" % js_str("已完成。" + "很长的一轮回复。" * (reply_len // 8)))
    rig.app("await setPanel(true); q('button[title=\"新对话\"]').click(); await sleep(400); return 1;")
    for k in range(prime):
        rig.post("上一轮的旧对话 %d-%d" % (i, k))
        rig.wait_idle(20)
    time.sleep(1.0)  # 600ms 防抖落盘
    rig.app("await setPanel(false); return 1;")
    if tool:
        rig.app("window.__MOCK__.plan = [{ tool: 'task', args: { task: 'write-range', params: { range: 'M%d', values: [[%d]] } } }]; window.__MOCK__.calls.length = 0; return 1;" % ((i % 9) + 1, i))
    else:
        rig.app("window.__MOCK__.calls.length = 0; return 1;")
    if setup:
        rig.app(JS_DELAY_TOOLS + setup)
    t0 = time.time()
    s, sent = rig.post(slow_text % i)
    t_post = time.time() - t0
    seen = []
    deadline = time.time() + 14
    while time.time() < deadline:
        b = rig.msgs()[1]
        seen.append([(x.get("role"), (x.get("text") or "")[:6], bool(x.get("messageId"))) for x in b.get("messages") or []])
        if not b.get("busy") and not b.get("pendingConfirm") and len(b.get("messages") or []) > 2:
            break
        if b.get("pendingConfirm"):
            rig.post("确认")
        time.sleep(0.05)
    time.sleep(1.2)
    rig.app(JS_DELAY_TOOLS + "restoreIdb(); return 1;")
    b = rig.msgs()[1]
    final = b.get("messages") or []
    users = [x for x in final if x.get("role") == "user"]
    asst = [x for x in final if x.get("role") == "assistant"]
    old = [x for x in final if "旧对话" in (x.get("text") or "")]
    new_user = [x for x in final if (slow_text % i)[:5] in (x.get("text") or "")]
    new_reply = [x for x in asst if not ("旧对话" in (x.get("text") or ""))]
    rows = [c for c in rig.app("return await idbSummary();") if not c["archived"]]
    dom = rig.app("return { dom_n: panelDom().length, value: cell('M%d'), mock_calls: window.__MOCK__.calls.length };" % ((i % 9) + 1))
    ok = bool(new_user) and any(x.get("messageId") == sent.get("messageId") for x in new_user) and bool(new_reply) and bool(old)
    why = []
    if not old:
        why.append("旧会话的消息不见了")
    if not new_user:
        why.append("API 发的用户消息从流水里消失")
    elif not any(x.get("messageId") == sent.get("messageId") for x in new_user):
        why.append("用户消息在但没挂 messageId")
    if not new_reply:
        why.append("这一轮的助手回复不见了")
    if rows and rows[0]["n"] != len(final):
        why.append("持久层条数(%d)≠流水条数(%d)" % (rows[0]["n"], len(final)))
    if tool and dom["value"] is not None and not new_user:
        why.append("表格写进去了（M%d=%s）但对话里没有这条用户消息" % ((i % 9) + 1, dom["value"]))
    return {"i": i, "verdict": "ok" if ok else "ANOMALY: " + "；".join(why), "post_ms": round(t_post * 1000), "conv_in_post": bool(sent.get("conversationId")),
            "entries": len(final), "peak_seen": max((len(v) for v in seen), default=0), "saw_then_lost": max((len(v) for v in seen), default=0) > len(final),
            "stored": [(c["n"], c["hist"]) for c in rows], "dom_n": dom["dom_n"], "value": dom["value"], "mock_calls": dom["mock_calls"], "texts": rig.texts(b)}


def group_race(rig):
    rig.app(JS_MOCK)
    rig.wait_bridge()
    cases = [
        ("instant mock", "竞态探针%d", False, "", 1, 0, 8),
        ("600ms mock", "慢600 竞态探针%d", False, "", 1, 0, 6),
        ("600ms mock + tool", "慢600 竞态写%d", True, "", 1, 0, 5),
        ("big history: 40 turns x 800 chars", "慢600 竞态探针%d", False, "", 40, 800, 4),
        ("idb getAll +150ms", "竞态探针%d", False, "delayIdb(150); return 1;", 1, 0, 3),
        ("idb getAll +150ms, 600ms mock", "慢600 竞态探针%d", False, "delayIdb(150); return 1;", 1, 0, 3),
        ("idb getAll +150ms, tool", "慢600 竞态写%d", True, "delayIdb(150); return 1;", 1, 0, 3),
        ("engine not ready 600ms", "竞态探针%d", False, "stallEngine(600); return 1;", 1, 0, 3),
        ("engine not ready 600ms, tool", "慢600 竞态写%d", True, "stallEngine(600); return 1;", 1, 0, 3),
    ]
    if os.environ.get("PROBE_RACE_NATURAL"):
        # 只要自然条件的样本（加大轮数估频率）：PROBE_RACE_NATURAL=1
        cases = [("instant mock", "竞态探针%d", False, "", 1, 0, 24), ("600ms mock", "慢600 竞态探针%d", False, "", 1, 0, 8),
                 ("600ms mock + tool", "慢600 竞态写%d", True, "", 1, 0, 8)]
    for label, slow_text, tool, setup, prime, reply_len, n in cases:
        rows = []
        for i in range(n):
            try:
                rows.append(race_once(rig, i, slow_text, tool, setup, prime, reply_len))
            except Exception as e:
                rows.append({"i": i, "verdict": "ERROR " + str(e)[:200]})
        bad = [r for r in rows if r.get("verdict") != "ok"]
        show("R1 first post with panel closed", case=label, runs=len(rows), anomalies=len(bad),
             summary=[(r["i"], r.get("verdict"), r.get("entries"), r.get("peak_seen"), r.get("post_ms"), r.get("stored"), r.get("value")) for r in rows])
        for r in bad[:2]:
            show("R1 detail", case=label, **r)
    # 对照：面板开着的时候不存在恢复，全部应当正常
    rows = []
    for i in range(4):
        rig.app("await setPanel(true); q('button[title=\"新对话\"]').click(); await sleep(400); return 1;")
        rig.app(JS_DELAY_TOOLS + "window.__MOCK__.plan = null; return 1;")
        rig.post("上一轮的旧对话 开%d" % i)
        rig.wait_idle(20)
        time.sleep(1.0)
        s, sent = rig.post("慢600 竞态探针 开%d" % i)
        rig.wait_idle(20)
        time.sleep(0.5)
        b = rig.msgs()[1]
        final = b.get("messages") or []
        rows.append(any(x.get("messageId") == sent.get("messageId") for x in final) and len(final) >= 4)
    show("R2 control panel open", runs=len(rows), ok=sum(1 for v in rows if v))


# ===========================================================================
# degrade：二次 / 三次启动
# ===========================================================================


class Squat(threading.Thread):
    def __init__(self, port):
        threading.Thread.__init__(self, daemon=True)
        self.port = port
        self.hits = []
        self.sock = socket.socket()
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(("127.0.0.1", port))
        self.sock.listen(16)
        self.sock.settimeout(0.5)
        self.stop = False

    def run(self):
        while not self.stop:
            try:
                c, _ = self.sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            try:
                c.settimeout(1.0)
                self.hits.append(c.recv(2000)[:300])
            except Exception:
                pass
            c.close()
        self.sock.close()


def group_degrade(rig, first_cfg):
    tok1, port1 = first_cfg["token"], first_cfg["port"]
    rig.stop_app()
    # L2：配置里的端口被别的进程占着
    squat = Squat(port1)
    squat.start()
    time.sleep(0.3)
    early = {}

    def on_config(cfg):
        if not early:
            early["at"] = time.time()
            early["post"] = rig.api("POST", "/v1/message", {"text": "webview 还没就绪时发的"}, token=cfg["token"], port=cfg["port"], timeout=15)
            early["get"] = rig.api("GET", "/v1/messages", token=cfg["token"], port=cfg["port"], timeout=15)
            early["health"] = rig.api("GET", "/v1/health", port=cfg["port"], timeout=15)
            early["ms"] = round((time.time() - early["at"]) * 1000)

    pre2 = {"port": port1, "token": tok1, "ok": True}
    CFG.write_text(json.dumps(pre2) + "\n")
    cfg2 = rig.launch(mode="approve", tag="L2 port occupied", on_config=on_config, wait_change_from=pre2)
    st, h = rig.api("GET", "/v1/health")
    show("G1 port occupied", old_port=port1, new_port=cfg2.get("port"), port_changed=cfg2.get("port") != port1, same_token=cfg2.get("token") == tok1,
         rewritten_file=rig.read_cfg() == cfg2, health=h, state_info=rig.app("return await window.__TAURI_INTERNALS__.invoke('sheetpi_assistant_api_info');"),
         panel_ok=rig.app("return { panel: (await setPanel(true)), docs: S.docs().length };"), squat_hits=len(squat.hits))
    rig.app(JS_MOCK)
    s, b = rig.post("换端口之后发一条")
    show("G1 message after fallback", status=s, err=b.get("error"))
    rig.wait_idle(10)
    try:
        # L2b：同一个 WebView 数据目录重启 app —— 文档说「app 重启后 reset:true，游标作废」
        idle = rig.wait_idle(20)
        cursor_before = (idle or {}).get("cursor")
        n_before = len((idle or {}).get("messages") or [])
        rig.stop_app()
        squat.stop = True
        cfg2b = rig.launch(mode="approve", tag="L2b restart same profile", reuse_home=True)
        rig.wait_bridge()
        r_closed = rig.msgs()[1]
        r_since = rig.msgs(since=cursor_before)[1]
        rig.app(JS_MOCK)
        st, sent = rig.post("重启之后面板关着时发的")
        rig.wait_idle(20)
        live = rig.msgs()[1]
        show("G2 restart", cfg_same=(cfg2b == cfg2), before={"cursor": cursor_before, "n": n_before},
             after_restart_panel_closed={"live": r_closed.get("live"), "known": r_closed.get("known"), "n": len(r_closed.get("messages") or []), "cursor": r_closed.get("cursor"), "reset": r_closed.get("reset")},
             since_old_cursor={"n": len(r_since.get("messages") or []), "seqs": [e.get("seq") for e in r_since.get("messages") or []]},
             first_post_after_restart={"conv_in_post": (sent.get("conversationId") or "")[:8], "same": sent.get("conversationId") == live.get("conversationId"), "reset": live.get("reset"), "n": len(live.get("messages") or []), "live_cursor": live.get("cursor"), "has_messageId": any(m.get("messageId") == sent.get("messageId") for m in live.get("messages") or [])},
             since_old_cursor_live=[e.get("seq") for e in (rig.msgs(since=cursor_before)[1].get("messages") or [])])

    except Exception as e:
        show("G2 restart", err=str(e)[:600])
        rig.stop_app()
    rig.stop_app()
    # L3：配置文件损坏
    CFG.write_text("{ this is not json")
    early3 = {}

    def on_config3(cfg):
        if not early3:
            early3["cfg"] = cfg
            early3["post"] = rig.api("POST", "/v1/message", {"text": "webview 还没就绪时发的"}, token=cfg["token"], port=cfg["port"], timeout=15)
            early3["health"] = rig.api("GET", "/v1/health", port=cfg["port"], timeout=15)
        return cfg

    cfg3 = rig.launch(mode="approve", tag="L3 corrupt config", on_config=on_config3)
    show("G2 corrupt config", new_port=cfg3.get("port"), token_rotated=cfg3.get("token") != tok1, old_token_on_new_port=rig.api("POST", "/v1/message", {"text": "x"}, token=tok1)[0],
         file=rig.read_cfg() == cfg3, old_port_answers=rig._port_in_use(port1))
    show("G3 webview not ready", L2={"post": early.get("post"), "get": early.get("get"), "health": early.get("health")},
         L3={"post": early3.get("post"), "health": early3.get("health")}, token=rig.token[:6] + "…")
    st, h = rig.api("GET", "/v1/health")
    show("G3 after ready", health=h, post_now=rig.post("就绪之后发一条")[0])
    rig.wait_idle(10)
    rig.stop_app()
    # L4：配置里端口为 0 / token 为空 / ok:false 的残页 → 都当没有配置，重新生成
    for name, body in (("port 0", {"port": 0, "token": "x" * 48, "ok": True}), ("empty token", {"port": 52301, "token": "", "ok": True}),
                       ("ok false", {"port": 52301, "token": "x" * 48, "ok": False, "error": "bind failed"}), ("privileged port", {"port": 80, "token": "y" * 48, "ok": True})):
        CFG.write_text(json.dumps(body) + "\n")
        try:
            cfgn = rig.launch(mode="approve", tag="L4 %s" % name, wait_change_from=body if name != "port 0" else None)
            show("G4 odd config", case=name, port=cfgn.get("port"), token_kept=cfgn.get("token") == body["token"], health=rig.api("GET", "/v1/health")[0],
                 mode=oct(CFG.stat().st_mode & 0o777))
        except Exception as e:
            show("G4 odd config", case=name, err=str(e)[:600])
        rig.stop_app()


# ===========================================================================


def main():
    only = [a for a in sys.argv[1:] if not a.startswith("-")]
    want = lambda g: (not only) or (g in only) or ("all" in only)  # noqa: E731
    if shutil.which("cargo") is None:
        print("需要 Rust 工具链"); return 2
    running = subprocess.run(["pgrep", "-f", r"target/debug/sheetpi|target/release/bundle.*MacOS/sheetpi"], capture_output=True)
    if running.returncode == 0:
        print("已有别的测试实例在跑，先退出再跑"); return 2
    rig = Rig()
    code = 0
    try:
        rig.start_vite()
        # 配置文件由 Rig 记住原样并在结束时还原；跑之前没有的话第一次启动走「首次启动」路径
        first_cfg = rig.launch(mode="approve", tag="L1 %s" % ("fresh start" if rig.cfg_before is None else "existing config"))
        def run(name, fn):
            # 一组里出错不该把后面的组一起带走（每组都要起 app，重来一次很贵）
            if not want(name):
                return
            try:
                fn()
            except Exception as e:
                show("GROUP failed", group=name, err="%s: %s" % (type(e).__name__, str(e)[:900]))

        run("surface", lambda: group_surface(rig))
        run("flow", lambda: group_flow(rig))
        run("bridge", lambda: group_bridge(rig))
        run("modes", lambda: group_modes(rig))
        run("session", lambda: group_session(rig))
        run("race", lambda: group_race(rig))
        run("degrade", lambda: group_degrade(rig, first_cfg))
    except Exception as e:
        show("PROBE aborted", err="%s: %s" % (type(e).__name__, str(e)[:800]), app_log_tail=rig.app_log.read_text(errors="replace")[-600:] if rig.app_log and rig.app_log.exists() else None)
        code = 1
    finally:
        rig.shutdown()
    return code


if __name__ == "__main__":
    sys.exit(main())
