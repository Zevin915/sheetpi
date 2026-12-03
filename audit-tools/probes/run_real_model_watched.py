#!/usr/bin/env python3
"""真实模型场景的“带监视”运行器：一个场景一个浏览器会话，页面崩溃也能留下证据。

和 probe_real_model.py 的区别（场景代码完全复用那边的 RM01–RM13）：
  - 第二条调试连接上的浏览器进程级网络事件：每次模型请求/响应、模型让它调了哪个工具、工具返回了什么；
    这些事件由浏览器进程发出，页面主线程卡住或崩溃时照样收得到。不记录任何请求头。
  - 页面内每秒一次的心跳：心跳一停，就是主线程开始卡的时刻。
  - 订阅浏览器的页面崩溃事件（Inspector.targetCrashed），并每 15 秒记录页面侧进程的 CPU。
  - 提前开启 CPU 采样：页面正常结束或中途还能响应时，取回采样并列出自身耗时最高的函数。
  - 页面卡死时用调试器“暂停”打断脚本、抓调用栈（probe_stream_crash.py 里有同样的做法）。

运行（在 sheetpi 目录下；需要 dev server 已启动；调用模型的场景会花额度）：
    .venv/bin/python3 audit-tools/probes/run_real_model_watched.py RM11_summary_date
    .venv/bin/python3 audit-tools/probes/run_real_model_watched.py RM13_dedup_remove_undo_steps     # 不调用模型，不需要 Key
输出：audit-tools/.work/out/real_model_watched/<场景>/ 下的 timeline.log、result.json、profile.cpuprofile
Key 的放法见 README“真实模型怎么跑”；没有配置 Key 时会跳过连接，只能跑不调用模型的场景。
"""
import json, os, subprocess, sys, threading, time, urllib.request
from pathlib import Path

os.environ["PROBE_WS_TIMEOUT"] = "1800"
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from websocket import create_connection
import harness
from harness import launch_chrome, dispose, js, LOCAL_OPENER, WORK
import probe_real_model as m

SCENARIO = sys.argv[1] if len(sys.argv) > 1 else "RM06_sql_truncation"
OUT = WORK / "out" / "real_model_watched" / SCENARIO.split("_")[0]
OUT.mkdir(parents=True, exist_ok=True)
T0 = time.time()


def say(s):
    line = f"[{time.time() - T0:7.1f}s {time.strftime('%H:%M:%S')}] {s}"
    print(line[:700], flush=True)
    with open(OUT / "timeline.log", "a", encoding="utf-8") as f:
        f.write(line + "\n")


def path_of(url):
    return url.replace("https://api.deepseek.com", "")


def parse_sse(body):
    content = ""; calls = {}; usage = None
    for line in body.splitlines():
        line = line.strip()
        if not line.startswith("data:"):
            continue
        d = line[5:].strip()
        if not d or d == "[DONE]":
            continue
        try:
            j = json.loads(d)
        except Exception:
            continue
        if j.get("usage"):
            usage = j["usage"]
        delta = (j.get("choices") or [{}])[0].get("delta") or {}
        if isinstance(delta.get("content"), str):
            content += delta["content"]
        for tc in delta.get("tool_calls") or []:
            k = tc.get("index", 0) if isinstance(tc.get("index", 0), int) else 0
            c = calls.setdefault(k, {"name": "", "args": ""})
            fn = tc.get("function") or {}
            c["name"] += fn.get("name") or ""
            c["args"] += fn.get("arguments") or ""
    parts = [f"{c['name']}{c['args'][:260]}" for k, c in sorted(calls.items())]
    if content.strip():
        parts.append("文字：" + content.strip()[:200])
    if usage:
        parts.append(f"用量 prompt={usage.get('prompt_tokens')} completion={usage.get('completion_tokens')}")
    return " | ".join(parts) or "（空）"


def summ_body(post):
    if not post:
        return "（无请求体）"
    try:
        b = json.loads(post)
    except Exception:
        return "（请求体不是 JSON）"
    msgs = b.get("messages") or []
    out = [f"model={b.get('model')} 消息 {len(msgs)} 条"]
    for msg in reversed(msgs):
        if msg.get("role") == "tool":
            c = msg.get("content")
            out.append("最后一条工具结果：" + (c if isinstance(c, str) else json.dumps(c, ensure_ascii=False))[:420])
            break
    for msg in reversed(msgs):
        if msg.get("role") == "assistant" and msg.get("tool_calls"):
            out.append("上一步模型的调用：" + " ; ".join(f"{t.get('function', {}).get('name')}{str(t.get('function', {}).get('arguments'))[:260]}" for t in msg["tool_calls"]))
            break
    for msg in reversed(msgs):
        if msg.get("role") == "user":
            c = msg.get("content")
            out.append("用户：" + (c if isinstance(c, str) else json.dumps(c, ensure_ascii=False))[:70])
            break
    return " ‖ ".join(out)


class Watcher(threading.Thread):
    def __init__(self, wsurl):
        super().__init__(daemon=True)
        self.ws = create_connection(wsurl, timeout=1800)
        self.mid = 0; self.pending = {}; self.reqs = {}; self.last_hb = None; self.hb_count = 0; self.alive = True

    def call(self, method, params=None):
        self.mid += 1; i = self.mid
        self.ws.send(json.dumps({"id": i, "method": method, "params": params or {}}))
        while i not in self.pending:
            self.pump()
        return self.pending.pop(i)

    def pump(self):
        msg = json.loads(self.ws.recv())
        if "id" in msg and ("result" in msg or "error" in msg):
            self.pending[msg["id"]] = msg
        else:
            self.handle(msg)

    def run(self):
        try:
            self.call("Network.enable", {"maxPostDataSize": 50_000_000})
            self.call("Runtime.enable")
            say("网络监视已开始")
            while self.alive:
                self.pump()
        except Exception as e:
            say(f"网络监视结束：{type(e).__name__} {str(e)[:120]}")

    def handle(self, msg):
        meth = msg.get("method"); p = msg.get("params") or {}
        if meth == "Network.requestWillBeSent":
            req = p.get("request") or {}; url = req.get("url", "")
            if "api.deepseek.com" in url:
                self.reqs[p["requestId"]] = url
                say(f"→ 请求 {req.get('method')} {path_of(url)}：{summ_body(req.get('postData'))}")
        elif meth == "Network.responseReceived":
            if p.get("requestId") in self.reqs:
                say(f"← 响应头 {p.get('response', {}).get('status')}")
        elif meth == "Network.loadingFinished":
            rid = p.get("requestId")
            if rid in self.reqs:
                say(f"← 响应结束 {path_of(self.reqs[rid])}")
                if "chat/completions" in self.reqs[rid]:
                    try:
                        say("   模型这一轮的输出：" + parse_sse(self.call("Network.getResponseBody", {"requestId": rid}).get("result", {}).get("body") or ""))
                    except Exception as e:
                        say(f"   取响应内容失败：{str(e)[:120]}")
        elif meth == "Network.loadingFailed":
            if p.get("requestId") in self.reqs:
                say(f"× 请求失败 {p.get('errorText')}")
        elif meth == "Runtime.consoleAPICalled":
            txt = " ".join(str(a.get("value", a.get("description") or "")) for a in p.get("args") or [])
            now = time.time()
            if txt.startswith("[hb]"):
                self.hb_count += 1
                if self.last_hb and now - self.last_hb > 2.5:
                    say(f"⚠ 页面主线程停顿 {now - self.last_hb:.1f} 秒后恢复响应（页面内计时 {txt[4:].strip()} ms）")
                self.last_hb = now
            else:
                say("页面日志：" + txt[:400])


def renderer_cpu(chrome_pid):
    out = subprocess.run(["ps", "-axo", "pid=,ppid=,%cpu=,rss=,command="], capture_output=True, text=True).stdout
    rows = []
    for line in out.splitlines():
        parts = line.split(None, 3)
        if len(parts) == 5 and parts[1] == str(chrome_pid) and "--type=renderer" in parts[4]:
            rows.append(f"渲染进程 {parts[0]} CPU {parts[3]}% 内存 {int(parts[2]) // 1024}MB")
    return "；".join(rows) or "未找到渲染进程"


def cpu_watch(chrome_pid, watcher):
    while True:
        time.sleep(15)
        stale = f"，页面已 {time.time() - watcher.last_hb:.0f} 秒没有心跳" if watcher.last_hb and time.time() - watcher.last_hb > 5 else ""
        say(f"（每 15 秒）{renderer_cpu(chrome_pid)}{stale}")


def summarize_profile(prof, interval):
    nodes = {n["id"]: n for n in prof.get("nodes", [])}
    total = (prof.get("endTime", 0) - prof.get("startTime", 0)) / 1e6
    lines = [f"CPU 采样：总时长 {total:.1f} 秒，{len(nodes)} 个函数节点"]
    top = sorted(nodes.values(), key=lambda n: -n.get("hitCount", 0))[:22]
    for n in top:
        if not n.get("hitCount"):
            break
        cf = n.get("callFrame") or {}
        url = (cf.get("url") or "").split("/")[-1].split("?")[0]
        lines.append(f"  自身耗时 {n['hitCount'] * interval / 1e6:7.2f} 秒  {cf.get('functionName') or '(匿名)'}  {url}:{(cf.get('lineNumber') or 0) + 1}")
    return "\n".join(lines)


def main():
    chrome, sess = launch_chrome(prefix="diag")
    try:
        if not sess.open_app():
            say("页面未就绪"); return
        try:
            setup = m.PROBES["R00_setup"](sess.send, sess.ev)
        except SystemExit as e:
            setup = {"connected": None}
            say(f"跳过连接（{str(e)[:60]}）：只能跑不调用模型的场景")
        say("连接：" + json.dumps({k: setup.get(k) for k in ("connected", "model", "permissionMode")} if isinstance(setup, dict) else setup, ensure_ascii=False))
        say(f"开始执行场景 {SCENARIO}")
        port = next(a for a in chrome.args if a.startswith("--remote-debugging-port=")).split("=")[1]
        info = json.load(LOCAL_OPENER.open(f"http://127.0.0.1:{port}/json", timeout=10))
        page = next(t for t in info if t["type"] == "page")
        w = Watcher(page["webSocketDebuggerUrl"]); w.start()
        threading.Thread(target=cpu_watch, args=(chrome.pid, w), daemon=True).start()
        sess.send("Profiler.enable")
        sess.send("Profiler.setSamplingInterval", {"interval": 1000})
        sess.send("Profiler.start")
        body = m.PROBES[SCENARIO]()
        code = js("console.log('[diag] 场景开始'); window.__HB0__ = Date.now(); setInterval(() => console.log('[hb] ' + (Date.now() - window.__HB0__)), 1000);\n" + body)
        try:
            out = sess.ev(code)
            say("场景返回：" + json.dumps(out, ensure_ascii=False)[:900])
            (OUT / "result.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
        except Exception as e:
            say(f"场景异常：{type(e).__name__} {str(e)[:300]}")
        try:
            prof = sess.send("Profiler.stop")["profile"]
            (OUT / "profile.cpuprofile").write_text(json.dumps(prof), encoding="utf-8")
            say(summarize_profile(prof, 1000))
        except Exception as e:
            say(f"取 CPU 采样失败：{type(e).__name__} {str(e)[:200]}")
    finally:
        dispose(sess)
        say("结束")


main()
