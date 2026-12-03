#!/usr/bin/env python3
"""流式响应 × 页面崩溃：用伪造的流式响应驱动真实的处理/渲染代码，不调用模型。

背景：2026-11-24 真实模型场景两次出现页面进程崩溃（RM11 有完整时间线）。时间线显示：最后一个工具已正常返回，
请求发出 0.1 秒后响应头到达（模型开始返回内容），随后响应一直没有结束，页面心跳停止，页面进程冲到 700% 以上的
CPU 后消失。单独重放那 13 步工具调用不会崩溃，所以触发点在“接收并处理模型流式返回内容”这条路径上。

做法：页面加载前把 window.fetch 换掉——发往 DeepSeek 对话接口的请求不再出网，由本脚本注入的“剧本”逐段返回
伪造的 SSE 数据；应用的流式解析、逐字渲染、工具调用分发走的都是它自己的真实代码。密钥用一串占位符
（只为了让应用认为“已连接”，不会发出去）。外部监控页面进程的 CPU/内存，并订阅浏览器的页面崩溃事件。

运行（在 sheetpi 目录下；需要 dev server 已启动；不调用模型、不消耗额度）：
    .venv/bin/python3 audit-tools/probes/probe_stream_crash.py            # 全部剧本，每个剧本一个独立浏览器
    .venv/bin/python3 audit-tools/probes/probe_stream_crash.py S1 S4      # 指定剧本
输出：audit-tools/.work/out/probe_stream_crash/<剧本>/ 下的 log.txt、monitor.csv、result.json
"""
import base64, json, os, sys, threading, time, urllib.request
from pathlib import Path
from websocket import create_connection

os.environ.setdefault("PROBE_WS_TIMEOUT", "90")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import launch_chrome, dispose, js, WORK, LOCAL_OPENER, URL
import probe_real_model as m          # 复用 INIT_JS（网络记录等）和 RM（侧栏操作辅助）

OUT = WORK / "out" / "probe_stream_crash"
DUMMY_KEY = "sk-probe-dummy-0000000000000000000000000000"

# 页面加载前注入：拦截发往对话接口的请求，按 window.__FAKE__.script 逐段返回伪造的 SSE
FAKE_FETCH_JS = r"""
(() => {
  const orig = window.fetch.bind(window);
  window.__FAKE__ = { script: null, calls: 0, sent: 0 };
  const enc = new TextEncoder();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    if (!/api\.deepseek\.com\/chat\/completions/.test(url)) return orig(input, init);
    let body = null; try { body = JSON.parse(init.body); } catch (e) {}
    const plan = window.__FAKE__.script; const idx = window.__FAKE__.calls++;
    const step = Array.isArray(plan) ? plan[Math.min(idx, plan.length - 1)] : plan;
    if (!step) return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    const chunk = step.chunk || 6, delay = step.delay ?? 6;
    const stream = new ReadableStream({
      async start(c) {
        const send = async (obj) => { c.enqueue(enc.encode("data: " + JSON.stringify(obj) + "\n\n")); window.__FAKE__.sent += 1; };
        const delta = (d, finish = null) => ({ id: "x", object: "chat.completion.chunk", model: body && body.model, choices: [{ index: 0, delta: d, finish_reason: finish }] });
        await send(delta({ role: "assistant", content: "" }));
        if (step.tool_calls) {
          for (let n = 0; n < step.tool_calls.length; n++) {
            const tc = step.tool_calls[n];
            await send(delta({ tool_calls: [{ index: n, id: "call_" + idx + "_" + n, type: "function", function: { name: tc.name, arguments: "" } }] }));
            const args = JSON.stringify(tc.args);
            for (let i = 0; i < args.length; i += Math.max(chunk * 20, 200)) { await sleep(delay); await send(delta({ tool_calls: [{ index: n, function: { arguments: args.slice(i, i + Math.max(chunk * 20, 200)) } }] })); }
          }
          await send(delta({}, "tool_calls"));
        }
        if (step.content) {
          const text = step.content;
          for (let i = 0; i < text.length; i += chunk) {
            await sleep(delay);
            await send(delta({ content: text.slice(i, i + chunk) }));
            if (step.logChunks) console.log("[chunk] " + (i + chunk));
          }
          await send(delta({}, "stop"));
        }
        await send({ id: "x", object: "chat.completion.chunk", model: body && body.model, choices: [], usage: { prompt_tokens: 12000, completion_tokens: 800, prompt_cache_hit_tokens: 9000 } });
        c.enqueue(enc.encode("data: [DONE]\n\n")); c.close();
        console.log("[fake] 第 " + idx + " 次响应已发完，共 " + (window.__FAKE__.sent) + " 段");
      }
    });
    return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
})();
"""


def table(rows, cols=4):
    head = "| 列" + " | 列".join(str(i) for i in range(cols)) + " |"
    sep = "|" + "---|" * cols
    body = "\n".join("| " + " | ".join(f"r{r}c{c}" for c in range(cols)) + " |" for r in range(rows))
    return f"已按日期汇总金额，结果如下：\n\n{head}\n{sep}\n{body}\n\n以上为汇总结果，已写入新工作表。\n"


# 剧本：每个剧本是一轮或多轮“模型响应”。content = 文字回复；tool_calls = 工具调用
SCRIPTS = {
    "S1_table_40_rows": {"content": table(40)},
    "S2_table_600_rows": {"content": table(600), "chunk": 12, "delay": 2},
    "S3_write_range_3000_rows": {"tool_calls": [{"name": "task", "args": {"task": "write-range", "params": {"sheet": "Sheet1", "startRow": 2, "startCol": 0, "values": [[f"r{r}c{c}" for c in range(3)] for r in range(3000)]}}}]},
    "S4_page_create_30kb_html": {"tool_calls": [{"name": "task", "args": {"task": "page-create", "params": {"title": "演示页", "html": "<!doctype html><html><body>" + ("<div class='box'>演示内容演示内容演示内容演示内容</div>\n" * 900) + "</body></html>"}}}]},
    "S5_markdown_many_pipes": {"content": "结果如下：\n\n" + "值" + "|" * 6000 + "\n\n完成。"},
    "S6_markdown_nested_stars": {"content": "说明：" + "*重点*" * 4000 + "\n\n完成。"},
    "S7_markdown_nested_brackets": {"content": "参见" + "[" * 8000 + "链接" + "]" * 8000 + "\n\n完成。"},
    "S8_unbroken_text_300k": {"content": "结果：" + "a" * 300000, "chunk": 400, "delay": 1},
    "S9_html_tags": {"content": "<div>" * 12000 + "\n\n完成。"},
    "S10_screenshot_then_long_text": [
        {"tool_calls": [{"name": "screenshot", "args": {"target": "viewport", "purpose": "检查"}}]},
        {"content": table(300), "chunk": 12, "delay": 2},
    ],
    # 最小触发条件与对照
    "S12_table_one_row": {"content": "结果：\n\n| 日期 | 金额 |\n|---|---|\n| 2024-01-01 | 23 |\n\n完成。"},
    "S13_orphan_pipe_line_one_chunk": {"content": "说明：\n\n| 这一行以竖线开头，但下一行不是表格分隔行\n\n完成。", "chunk": 100000, "delay": 1},
    "S14_bullet_list_40": {"content": "结果：\n\n" + "\n".join(f"- 第 {i} 项：数值 {i * 3}" for i in range(40)) + "\n\n完成。"},
    "S15_prose_1600": {"content": "结果说明：" + "这一段是普通的文字说明，没有任何表格或特殊符号，用来对照。" * 48 + "\n\n完成。"},
    "S16_code_block": {"content": "示例代码：\n```js\nfunction add(a, b) {\n  return a + b;\n}\n```\n\n完成。"},
    "S11_ten_tool_calls": {"tool_calls": [{"name": "task", "args": {"task": "format-style", "params": {"range": f"A{r+1}:B{r+1}", "style": {"bold": True}}}} for r in range(10)]},
}


class Watch(threading.Thread):
    """第二条调试连接：收页面崩溃事件和页面日志。"""
    def __init__(self, url, say):
        super().__init__(daemon=True); self.ws = create_connection(url, timeout=900); self.say = say; self.crashed = None; self.chunks = 0; self.alive = True

    def run(self):
        try:
            self.ws.send(json.dumps({"id": 1, "method": "Inspector.enable", "params": {}}))
            self.ws.send(json.dumps({"id": 2, "method": "Runtime.enable", "params": {}}))
            while True:
                msg = json.loads(self.ws.recv()); meth = msg.get("method"); p = msg.get("params") or {}
                if meth == "Inspector.targetCrashed":
                    self.crashed = time.time(); self.say("★★★★ 浏览器报告：页面已崩溃")
                elif meth == "Runtime.consoleAPICalled":
                    txt = " ".join(str(a.get("value", a.get("description") or "")) for a in p.get("args") or [])
                    if txt.startswith("[chunk]"): self.chunks += 1
                    elif not txt.startswith(("[vite]", "Download the React", "Invalid DOM")): self.say("页面日志：" + txt[:160])
        except Exception as e:
            self.alive = False; self.say(f"监视连接结束：{type(e).__name__} {str(e)[:80]}")


def procs(chrome_pid):
    out = os.popen(f"ps -axo pid=,ppid=,rss=,cputime=,command=").read()
    rows = {}
    for line in out.splitlines():
        p = line.split(None, 4)
        if len(p) == 5 and p[1] == str(chrome_pid) and "--type=renderer" in p[4] and "--top-chrome-webui" not in p[4]:
            parts = p[3].split(":"); secs = int(parts[0]) * 60 + float(parts[1]) if len(parts) == 2 else (int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2]) if len(parts) == 3 else float(parts[0]))
            rows[int(p[0])] = (int(p[2]) / 1048576, secs)
    return rows


class Profiler(threading.Thread):
    """第三条调试连接：页面还活着的时候反复做 1 秒钟的 CPU 采样，每一段都立刻取回。页面崩溃也不丢。"""
    def __init__(self, url, say, outdir, stop):
        super().__init__(daemon=True); self.ws = create_connection(url, timeout=20); self.say = say; self.out = outdir; self.stop = stop; self.mid = 0

    def call(self, method, params=None):
        self.mid += 1; i = self.mid
        self.ws.send(json.dumps({"id": i, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == i:
                if "error" in msg: raise RuntimeError(str(msg["error"])[:120])
                return msg["result"]

    def run(self):
        try:
            self.call("Profiler.enable"); self.call("Profiler.setSamplingInterval", {"interval": 500})
            n = 0
            while not self.stop.is_set():
                try:
                    self.call("Profiler.start"); time.sleep(1.0); prof = self.call("Profiler.stop")["profile"]
                except Exception as e:
                    self.say(f"采样中止（页面不再响应）：{type(e).__name__} {str(e)[:80]}"); break
                n += 1
                (self.out / f"profile_{n:02d}.cpuprofile").write_text(json.dumps(prof), encoding="utf-8")
                nodes = {x["id"]: x for x in prof.get("nodes", [])}
                busy = sum(x.get("hitCount", 0) for x in nodes.values() if (x.get("callFrame") or {}).get("functionName") != "(idle)") * 0.5
                top = sorted(nodes.values(), key=lambda x: -x.get("hitCount", 0))[:8]
                parts = []
                for x in top:
                    cf = x.get("callFrame") or {}
                    if not x.get("hitCount"): break
                    parts.append(f"{cf.get('functionName') or '(匿名)'}@{(cf.get('url') or '').split('/')[-1].split('?')[0][:28]}:{(cf.get('lineNumber') or 0) + 1}={x['hitCount'] * 0.5:.1f}s")
                self.say(f"采样 {n}（第 {n}–{n + 1} 秒）：忙 {busy:.1f}s  " + "  ".join(parts)[:520])
            self.say(f"共取回 {n} 段采样")
        except Exception as e:
            self.say(f"采样线程结束：{type(e).__name__} {str(e)[:80]}")


class Pauser(threading.Thread):
    """主线程被一个很长的同步任务占住时，CPU 采样取不回来；调试器的“暂停”可以打断正在执行的脚本并报告调用栈。"""
    def __init__(self, url, say, outdir, stop, first=2.5, every=4.0):
        super().__init__(daemon=True); self.ws = create_connection(url, timeout=15); self.say = say; self.out = outdir; self.stop = stop; self.first = first; self.every = every; self.mid = 0; self.events = []; self.got = 0

    def _send(self, method, params=None):
        self.mid += 1; i = self.mid; self.events = []
        self.ws.send(json.dumps({"id": i, "method": method, "params": params or {}}))
        deadline = time.time() + 8
        while True:
            left = deadline - time.time()
            if left <= 0: raise TimeoutError("没有回音")
            self.ws.settimeout(left)
            try: msg = json.loads(self.ws.recv())
            except Exception as e: raise TimeoutError(f"{type(e).__name__}")
            if "method" in msg: self.events.append(msg)
            if msg.get("id") == i: return msg

    def run(self):
        try:
            self._send("Debugger.enable"); time.sleep(self.first)
            n = 0
            while not self.stop.is_set() and n < 4:
                try: self._send("Debugger.pause")
                except Exception as e: self.say(f"暂停请求无回音（{e}）"); break
                t0 = time.time()
                while time.time() - t0 < 6 and not any(e["method"] == "Debugger.paused" for e in self.events):
                    self.ws.settimeout(1.0)
                    try: self.events.append(json.loads(self.ws.recv()))
                    except Exception: pass
                paused = next((e for e in self.events if e["method"] == "Debugger.paused"), None)
                if not paused: self.say("暂停请求已发，但 6 秒内没有进入暂停状态"); break
                n += 1; self.got = n; frames = paused["params"].get("callFrames", [])
                (self.out / f"paused_{n}.json").write_text(json.dumps(paused["params"], ensure_ascii=False, indent=1), encoding="utf-8")
                self.say(f"◆ 第 {n} 次暂停成功（原因 {paused['params'].get('reason')}），调用栈 {len(frames)} 帧，最上面 22 帧：")
                for i, f in enumerate(frames[:22]):
                    loc = f.get("location", {}); url = loc.get("url", "").split("/")[-1].split("?")[0]
                    self.say(f"     #{i} {f.get('functionName') or '(匿名)'}  {url}:{loc.get('lineNumber', 0) + 1}:{loc.get('columnNumber', 0) + 1}")
                self._send("Debugger.resume"); time.sleep(self.every)
        except Exception as e:
            self.say(f"暂停线程结束：{type(e).__name__} {str(e)[:100]}")


def run_script(name, script):
    # 只有工具调用的剧本，第二轮原样再来一遍会重复几十轮（那不是模型的行为）：后面跟一句普通的完成语
    script = script if isinstance(script, list) else [script, {"content": "已完成，结果如上。"}]
    out = OUT / name; out.mkdir(parents=True, exist_ok=True)
    t0 = time.time(); lines = []
    def say(s):
        line = f"[{time.time() - t0:6.1f}s] {s}"; lines.append(line); print(f"{name} {line[:300]}", flush=True)
    chrome, sess = launch_chrome(prefix="stream_crash")
    result = {"script": name}
    try:
        sess.send("Page.enable")
        sess.send("Page.addScriptToEvaluateOnNewDocument", {"source": FAKE_FETCH_JS})     # 先装伪造响应
        sess.send("Page.addScriptToEvaluateOnNewDocument", {"source": m.INIT_JS})         # 再装网络记录：与真实会话一样，记录器会解析这段流式响应
        if not sess.open_app():
            say("页面未就绪"); return result
        # 占位密钥：走应用自己的设置界面保存，应用显示“已连接”即可（请求已被拦截，不会出网）
        sess.ev("window.__TMP_KEY__ = " + json.dumps(DUMMY_KEY) + "; true")
        rect = sess.ev("(() => { const r = document.querySelector('button.settings-gear')?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()")
        for kind in ("mousePressed", "mouseReleased"):
            sess.send("Input.dispatchMouseEvent", {"type": kind, "x": rect["x"], "y": rect["y"], "button": "left", "clickCount": 1})
        time.sleep(0.8)
        connected = sess.ev(m.full(r"""
[...document.querySelectorAll('.settings-tab')].find((b) => b.textContent.trim() === '智能')?.click(); await sleep(400);
const inp = document.querySelector('input.agent-key-input');
Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, window.__TMP_KEY__); inp.dispatchEvent(new Event('input', { bubbles: true }));
for (let i = 0; i < 20; i++) { await sleep(200); if (document.querySelector('.ai-conn.on')) break; }
const ok = document.querySelector('.ai-conn')?.textContent.trim() || null; document.querySelector('.settings-close')?.click(); await sleep(400); return ok;
"""))
        result["connected"] = connected
        port = next(a for a in chrome.args if a.startswith("--remote-debugging-port=")).split("=")[1]
        page = next(t for t in json.load(LOCAL_OPENER.open(f"http://127.0.0.1:{port}/json", timeout=10)) if t["type"] == "page")
        w = Watch(page["webSocketDebuggerUrl"], say); w.start()
        stop = threading.Event(); samples = []
        pauser = Pauser(page["webSocketDebuggerUrl"], say, out, stop); pauser.start()
        def mon():
            prev, prev_t = None, time.time()
            while not stop.is_set():
                cur = procs(chrome.pid); now = time.time(); dt = now - prev_t
                for pid, (rss, cpu) in cur.items():
                    cores = (cpu - prev[pid][1]) / dt if prev and pid in prev and dt > 0 else 0.0
                    samples.append((round(now - t0, 1), pid, round(rss), round(cores, 2)))
                    if cores > 2 or rss > 1500: say(f"（进程）pid {pid} 内存 {rss:.0f}MB {cores:.1f} 核")
                if prev and set(cur) - set(prev) and len(samples) > 10: say(f"（进程）新增 {sorted(set(cur) - set(prev))}")
                if prev and set(prev) - set(cur) and len(samples) > 10: say(f"☆ 渲染类进程减少 {sorted(set(prev) - set(cur))}（多为浏览器的备用进程；页面是否崩溃以崩溃事件为准）")
                prev, prev_t = cur, now; time.sleep(0.5)
        threading.Thread(target=mon, daemon=True).start()
        sess.ev("window.__FAKE__.script = " + json.dumps(script, ensure_ascii=False) + "; true")
        say(f"开始：剧本 {name}（伪造响应 {'多轮' if isinstance(script, list) else '单轮'}）")
        try:
            res = sess.ev(js(m.RM + r"""
const st = await RM.begin('auto');
await load({ 0: { 0: C('日期'), 1: C('金额') }, 1: { 0: C('2024-01-01'), 1: C(10) }, 2: { 0: C('2024-01-02'), 1: C(20) } }, 'StreamCrash');
const t0 = performance.now(); let maxStall = 0; let last = performance.now();
const r = await RM.run('帮我把这张表整理一下并说明结果', 120000, 40);
const lastMsg = (r.chat.filter((x) => x.kind === 'assistant').pop() || {}).text || '';
return { ms: r.ms, modelRequests: r.modelRequests, events: r.events, lastAssistantChars: lastMsg.length, lastAssistantHead: lastMsg.slice(0, 160), toolNames: r.chat.filter((x) => x.kind === 'tool').map((x) => x.name + (x.failed ? '(失败)' : '')), error: r.error };
"""))
            result.update(res); result["outcome"] = "completed"; say("场景正常结束：" + json.dumps(res, ensure_ascii=False)[:500])
        except Exception as e:
            result["outcome"] = "no-response"; result["error"] = f"{type(e).__name__}: {str(e)[:200]}"; say(f"场景没有返回：{result['error']}｜伪造响应已发段数（页面外统计不到时为 0）：{w.chunks}")
        time.sleep(3)
        result["crashed"] = bool(w.crashed)
        if w.crashed:
            # 崩溃后用同一份浏览器配置重新打开：那条消息如果被保存并在加载时渲染，会形成“一打开就崩”的死循环
            w.crashed = None
            try:
                sess.close()                                          # 原连接随页面一起失效，换一条新的
                page2 = next(t for t in json.load(LOCAL_OPENER.open(f"http://127.0.0.1:{port}/json", timeout=10)) if t["type"] == "page")
                ws2 = create_connection(page2["webSocketDebuggerUrl"], timeout=15); sess.ws = ws2; sess.mid = 0
                sess.send("Page.navigate", {"url": URL}); time.sleep(9)        # 不要发需要旧页面进程回应的指令（Page.enable 等），它已经死了
                result["crashOnReload"] = bool(w.crashed); say(f"重新打开应用 9 秒后：{'★ 再次崩溃' if w.crashed else '没有崩溃'}")
                if not w.crashed:
                    try:
                        opened = sess.ev("(() => { const b = document.querySelector('button[aria-label=\"打开智能侧边栏\"]'); if (b) b.click(); return !!b; })()")
                        time.sleep(9); result["sidebarOpened"] = opened; result["crashOnSidebarOpen"] = bool(w.crashed)
                        say(f"点开智能侧栏 9 秒后：{'★ 崩溃' if w.crashed else '没有崩溃'}")
                    except Exception as e:
                        result["crashOnSidebarOpen"] = True; say(f"点开智能侧栏后页面失去响应（{type(e).__name__}）")
            except Exception as e:
                say(f"崩溃后重开检查没做成：{type(e).__name__} {str(e)[:100]}")
            w.crashed = True
        result["peak"] = {"rssMB": max((s[2] for s in samples), default=0), "cores": max((s[3] for s in samples), default=0)}
        result["outcome"] = "crashed" if w.crashed else result["outcome"]
        say(f"结论：{result['outcome']}｜峰值 内存 {result['peak']['rssMB']}MB、{result['peak']['cores']} 核")
        stop.set()
    finally:
        dispose(sess)
        (out / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
        (out / "log.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return result


if __name__ == "__main__":
    names = [a for a in sys.argv[1:] if a in SCRIPTS] or list(SCRIPTS)
    summary = []
    for n in names:
        try:
            r = run_script(n, SCRIPTS[n])
        except Exception as e:
            r = {"script": n, "outcome": "probe-error", "error": f"{type(e).__name__}: {str(e)[:200]}"}; print(f"{n} 探针自身出错：{r['error']}")
        summary.append(f"{r['script']:28s} {r.get('outcome', '?'):12s} 峰值内存 {r.get('peak', {}).get('rssMB', '?')}MB 峰值 {r.get('peak', {}).get('cores', '?')} 核  {str(r.get('error', ''))[:120]}")
    print("\n==== 汇总 ====\n" + "\n".join(summary))
