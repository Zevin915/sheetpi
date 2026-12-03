#!/usr/bin/env python3
"""SheetPi 审计探针 · 通用骨架（2026-11-23 审计时使用，之后可复用）。

作用：静音启动 headless Chrome → CDP → 打开 SheetPi（需要 dev server 已在运行）→ 依次执行探针 → 保存结果。

用法（在 probe_*.py 里）：
    from harness import probe, run, js
    @probe("探针名")
    def _():
        return r'''...返回 JSON 可序列化的对象...'''     # 浏览器里执行的 async IIFE 主体
    run(PROBES)
    需要直接发 CDP 指令的探针，写成 def name(send, ev) 并登记：PROBES["名"] = name

探针 JS 里可用的预置变量（见 PRELUDE）：
    S = window.__SHEETPI__（仅 dev 构建存在的调试钩子）、api、sleep、C()、mk()、load()、lastDoc()

静音保证（重要）：--mute-audio + 页面加载前拦截 speechSynthesis.speak / AudioContext.createOscillator / 媒体播放。
    任何探针都【不要】打开“语音助手”面板——进入语音模式会触发提示音和 TTS 播报。
    项目的 scripts/e2e.py 原件里含语音用例，安静环境下请改用 make_e2e_muted.py 生成的副本。

环境变量：
    SHEETPI_URL              页面地址，默认 http://localhost:5188/
    PROBE_OUT               结果目录，默认 audit-tools/.work/out/<脚本名>/
    PROBE_WS_TIMEOUT        单次 CDP 调用超时秒数，默认 240
    SHEETPI_CHROME           Chrome 可执行文件路径（默认 macOS 上的 Google Chrome）

命令行参数：要单独运行的探针名（空格分隔），不给则全部运行。
"""
import inspect, json, os, shutil, socket, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path

from websocket import create_connection

HERE = Path(__file__).resolve().parent     # audit-tools/probes
ROOT = HERE.parent                         # audit-tools
PROJ = ROOT.parent                         # sheetpi
WORK = ROOT / ".work"
URL = os.environ.get("SHEETPI_URL", "http://localhost:5188/")
LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))     # 连本机调试端口：明确不经过任何代理


def wait_debug_port(port, chrome=None, timeout=30):
    """轮询 Chrome 的 /json 直到调试端口就绪，返回目标列表。浏览器提前退出或超时则抛出最后一次的错误。"""
    deadline, last = time.time() + timeout, None
    while True:
        try:
            return json.load(LOCAL_OPENER.open(f"http://127.0.0.1:{port}/json", timeout=5))
        except Exception as e:
            last = e
            if (chrome is not None and chrome.poll() is not None) or time.time() > deadline:
                raise
            time.sleep(0.25)
WS_TIMEOUT = int(os.environ.get("PROBE_WS_TIMEOUT", "240"))
CHROME = os.environ.get("SHEETPI_CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")

AUDIO_STUB = (
    "(() => { try { "
    "if (window.speechSynthesis) { window.speechSynthesis.speak = () => {}; } "
    "const AC = window.AudioContext || window.webkitAudioContext; "
    "if (AC) { const o = AC.prototype.createOscillator; "
    "AC.prototype.createOscillator = function () { const n = o.call(this); n.start = () => {}; n.stop = () => {}; return n; }; } "
    "HTMLMediaElement.prototype.play = function () { return Promise.resolve(); }; "
    "} catch (e) {} })();"
)

PRELUDE = r"""
const S = window.__SHEETPI__;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const api = S.api;
const C = (v, extra = {}) => typeof v === 'number' ? { v, t: 2, ...extra } : (v && typeof v === 'object' && (v.f !== undefined)) ? { ...v } : { v, t: 1, ...extra };
const mk = (cells, name, o = {}) => {
  const sid = o.sid || 's1';
  // 列数 / 行数可以按需指定（o.cols / o.rows；附加表用 extra.cols / extra.rows），不传时和以前一样
  const sheets = { [sid]: { id: sid, name: o.sheetName || 'Sheet1', rowCount: o.rows || 4000, columnCount: o.cols || 26, cellData: cells, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } } };
  for (const extra of (o.extraSheets || [])) sheets[extra.id] = { id: extra.id, name: extra.name, rowCount: extra.rows || 100, columnCount: extra.cols || 26, cellData: {}, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } };
  return { id: 'p' + Math.random().toString(36).slice(2, 8), name, sheetOrder: Object.keys(sheets), sheets, styles: o.styles || {} };
};
const load = async (cells, name, o) => { await S.loadSnapshot(mk(cells, name, o), name + '.xlsx', null); await sleep(900); return api.getActiveWorkbook().getActiveSheet(); };
const lastDoc = () => { const d = S.docs(); return d[d.length - 1]; };
"""

PROBES = {}


def probe(name):
    def deco(fn):
        PROBES[name] = fn
        return fn
    return deco


def js(body):
    """把探针主体包成 async IIFE（前置 PRELUDE）。"""
    return "(async () => {\n" + PRELUDE + body + "\n})()"


def _ready(expr):
    return "typeof window.__SHEETPI__==='object' && !!window.__SHEETPI__.api && typeof window.__SHEETPI__.runTask==='function' && " + expr


def launch_chrome(prefix, window_size="1440,900", extra_args=()):
    """启动静音 headless Chrome，返回 (进程, CDP 会话封装)。调用方负责调用 close()。"""
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    profile = tempfile.mkdtemp(prefix=f"sheetpi-{prefix}-")
    chrome = subprocess.Popen([
        CHROME, "--headless=new", "--no-sandbox", "--disable-gpu", "--mute-audio",
        "--autoplay-policy=user-gesture-required", f"--window-size={window_size}",
        f"--remote-debugging-port={port}", "--no-first-run", f"--user-data-dir={profile}", "about:blank",
        *extra_args,
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    class Session:
        def __init__(self):
            self.ws = None
            self.mid = 0
            self.on_event = None      # 可选：等待响应期间收到的事件（如弹出的对话框）交给它处理
            info = wait_debug_port(port, chrome)        # 等调试端口真正就绪（Chrome 冷启动有时要 3–4 秒；固定等 2 秒会偶发“连接被拒绝”）
            self.ws = create_connection(
                next(t["webSocketDebuggerUrl"] for t in info if t["type"] == "page"), timeout=WS_TIMEOUT)

        def send(self, method, params=None):
            self.mid += 1
            self.ws.send(json.dumps({"id": self.mid, "method": method, "params": params or {}}))
            while True:
                msg = json.loads(self.ws.recv())
                if msg.get("id") == self.mid:
                    if "error" in msg:
                        raise RuntimeError(f"{method}: {msg['error']}")
                    return msg["result"]
                if self.on_event is not None and "method" in msg:
                    self.on_event(msg)

        def ev(self, expr):
            r = self.send("Runtime.evaluate", {"expression": expr, "awaitPromise": True, "returnByValue": True})
            if r.get("exceptionDetails"):
                raise RuntimeError(json.dumps(r["exceptionDetails"], ensure_ascii=False)[:1500])
            return r["result"].get("value")

        def shot(self, path):
            import base64
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).write_bytes(base64.b64decode(self.send("Page.captureScreenshot", {"format": "png"})["data"]))

        def open_app(self, url=URL, ready_expr="true", wait_ready_s=30, require_hook=True):
            """打开页面并等待就绪。require_hook=True 要求 dev 构建的 __SHEETPI__ 钩子；
            生产包没有该钩子，此时传 require_hook=False 并用 ready_expr 描述就绪条件。"""
            self.send("Page.enable")
            self.send("Page.addScriptToEvaluateOnNewDocument", {"source": AUDIO_STUB})
            self.send("Page.navigate", {"url": url})
            expr = _ready(ready_expr) if require_hook else ready_expr
            deadline = time.time() + wait_ready_s
            while time.time() < deadline:
                time.sleep(0.5)
                try:
                    if self.ev(expr):
                        time.sleep(1.5)
                        return True
                except Exception:
                    pass
            return False

        def close(self):
            try:
                self.ws.close()
            except Exception:
                pass

    try:
        sess = Session()
    except Exception:
        chrome.terminate()
        shutil.rmtree(profile, ignore_errors=True)
        raise
    sess._chrome, sess._profile = chrome, profile
    return chrome, sess


def dispose(sess):
    """结束浏览器并清理本次创建的配置目录（项目现有测试脚本不清理，临时目录已因此堆积数十 GB）。"""
    try:
        sess.close()
    except Exception:
        pass
    chrome = getattr(sess, "_chrome", None)
    if chrome:
        chrome.terminate()
        try:
            chrome.wait(10)
        except Exception:
            pass
    shutil.rmtree(getattr(sess, "_profile", ""), ignore_errors=True)


def failed_flags(results):
    """结果里所有为假的布尔值 + 探针错误（以 _ 开头的键是原始数据，不计）。自检探针用它逐项数通过 / 失败。"""
    bad, total = [], 0

    def walk(x, path):
        if isinstance(x, dict):
            for k, v in x.items():
                if str(k).startswith("_"):
                    continue
                walk(v, f"{path}.{k}" if path else k)
        elif isinstance(x, list):
            for i, v in enumerate(x):
                walk(v, f"{path}[{i}]")
        elif x is True:
            nonlocal total
            total += 1
        elif x is False:
            bad.append(path)

    for name, res in results.items():
        if isinstance(res, dict) and "PROBE_ERROR" in res:
            bad.append(f"{name}: PROBE_ERROR {str(res['PROBE_ERROR'])[:160]}")
        else:
            walk(res, name)
    return bad, total


def run(all_probes, only=None, window_size="1440,900"):
    """window_size 给需要更大画面的探针用（例如要拖动屏幕下方的图表）。"""
    script = Path(sys.argv[0]).stem
    out_dir = Path(os.environ.get("PROBE_OUT") or WORK / "out" / script)
    out_dir.mkdir(parents=True, exist_ok=True)
    only = only or [x for x in os.environ.get("PROBE_ONLY", "").split(",") if x] or sys.argv[1:]

    input_b64 = WORK / "node" / "input.b64"       # 由 node/mk-input.ts 生成；没有则跳过依赖它的探针
    chrome, sess = launch_chrome(prefix=script, window_size=window_size)
    results = {}
    try:
        if not sess.open_app():
            print(f"页面未就绪：确认 dev server 在运行（{URL}），且是 dev 构建（生产包没有 __SHEETPI__ 钩子）")
            sys.exit(2)
        if input_b64.exists():
            sess.ev("window.__INPUT_B64__ = " + json.dumps(input_b64.read_text().strip()) + "; true")
        for name, fn in all_probes.items():
            if only and name not in only:
                continue
            t0 = time.time()
            try:
                out = fn(sess.send, sess.ev) if len(inspect.signature(fn).parameters) == 2 else sess.ev(js(fn()))
                if isinstance(out, dict) and "snap" in out:      # 探针要求把快照落盘，供 node/inspect.ts 再加工
                    (out_dir / f"{name}.snap.json").write_text(json.dumps(out.pop("snap"), ensure_ascii=False))
                if isinstance(out, dict) and "importSnap" in out:
                    (out_dir / f"{name}.importSnap.json").write_text(json.dumps(out["importSnap"], ensure_ascii=False))
                    (out_dir / f"{name}.appSnap.json").write_text(json.dumps(out["appSnap"], ensure_ascii=False))
                    out = {"saved": [f"{name}.importSnap.json", f"{name}.appSnap.json"],
                           "importKeys": sorted(out["importSnap"].keys()), "appKeys": sorted(out["appSnap"].keys())}
                results[name] = out
                print(f"### {name} ({time.time() - t0:.1f}s)\n{json.dumps(out, ensure_ascii=False, indent=1)}\n", flush=True)
            except Exception as e:
                results[name] = {"PROBE_ERROR": str(e)[:600]}
                print(f"### {name} PROBE_ERROR: {str(e)[:600]}\n", flush=True)
    finally:
        dispose(sess)
        (out_dir / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1))
        print(f"结果已保存：{out_dir / 'results.json'}")
    return results
