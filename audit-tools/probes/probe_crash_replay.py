#!/usr/bin/env python3
"""崩溃重放：不经过模型，把一次真实模型会话里的工具调用按原顺序逐步重放，定位页面在哪一步之后崩溃。

背景：2026-11-24 真实模型场景 RM11（“按日期汇总金额”）跑到一半页面失去响应。网络监视显示，最后一步工具已经正常返回，
页面是在等模型响应时空闲状态下停住的；页面进程在停住前冲到 700% 以上的 CPU，随后进程消失——是页面进程崩溃，不是卡死。
这里把当时的 13 步工具调用原样重放（侧栏打开，与当时一致），每步单独下发、单独计时。

外部监控（都不依赖页面主线程）：
  - 页面进程的 CPU 核数与内存：每 0.5 秒采一次（ps）；
  - 浏览器的页面崩溃事件：第二条调试连接上的 Inspector.targetCrashed；
  - 每步之后发一条最简单的求值，确认页面还响应。

运行（在 sheetpi 目录下；需要 dev server 已启动；不调用模型、不消耗额度）：
    .venv/bin/python3 audit-tools/probes/probe_crash_replay.py            # 全部步骤
    .venv/bin/python3 audit-tools/probes/probe_crash_replay.py 7 8 9      # 只重放第 7–9 步（前面按需保留 load）
输出：audit-tools/.work/out/probe_crash_replay/ 下的 steps.log、monitor.csv
"""
import json, os, re, subprocess, sys, threading, time, urllib.request
from pathlib import Path
from websocket import create_connection

os.environ["PROBE_WS_TIMEOUT"] = "40"
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import launch_chrome, dispose, js, WORK, LOCAL_OPENER

OUT = WORK / "out" / "probe_crash_replay"
T0 = time.time()
armed = threading.Event()          # 开始重放之后，进程消失才值得报告（启动、导航时的进程切换属正常）

# 与 RM11 时间线一致的工具调用顺序（表达式，在页面里求值，返回 Promise）
LOAD = r"""(async () => { const cells = { 0: { 0: C('日期'), 1: C('金额') } }; [45292, 45292, 45293, 45293, 45292].forEach((d, i) => { cells[i + 1] = { 0: C(d, { s: 'd' }), 1: C([10, 5, 20, 7, 8][i]) }; });
  const sh = await load(cells, 'SumDateReal', { styles: { d: { n: { pattern: 'yyyy-mm-dd' } } } });
  document.querySelector('button[aria-label="打开智能侧边栏"]')?.click(); await sleep(900); return { sheet: sh.getSheetName(), sidebar: !!document.querySelector('.agent-inputbox textarea') }; })()"""
STEPS = [
    ("summary 不带区域", "S.runTask('summary', { rowFields: ['日期'], values: [{ field: '金额', agg: 'sum' }], sheet: 'Sheet1' })"),
    ("summary 带 A1:B6", "S.runTask('summary', { range: 'A1:B6', rowFields: ['日期'], sheet: 'Sheet1', values: [{ agg: 'sum', field: '金额' }] })"),
    ("formula-evaluate =SUM(B2:B6)", "S.runTask('formula-evaluate', { formula: '=SUM(B2:B6)', sheet: 'Sheet1' })"),
    ("sql-query 汇总表 SELECT *", "S.runTask('sql-query', { sql: 'SELECT * FROM data', sheet: '汇总表', limit: 20 })"),
    ("formula-evaluate =B2+B3 汇总表", "S.runTask('formula-evaluate', { formula: '=B2+B3', sheet: '汇总表' })"),
    ("screenshot viewport", "S.agentRun('screenshot', { target: 'viewport', purpose: '检查汇总表实际显示值' })"),
    ("sql-query Sheet1 GROUP BY 日期 ORDER BY 日期", "S.runTask('sql-query', { limit: 20, sheet: 'Sheet1', sql: 'SELECT 日期, SUM(金额) AS 金额合计 FROM data GROUP BY 日期 ORDER BY 日期' })"),
    ("summary 再做一次 → 汇总表_1", "S.runTask('summary', { range: 'A1:B6', rowFields: ['日期'], sheet: 'Sheet1', values: [{ agg: 'sum', field: '金额' }] })"),
    ("sql-query 汇总表_1 SELECT *", "S.runTask('sql-query', { limit: 20, sheet: '汇总表_1', sql: 'SELECT * FROM data' })"),
    ("new-sheet 按日期汇总", "S.runTask('new-sheet', { name: '按日期汇总' })"),
    ("write-range 4 行", "S.runTask('write-range', { sheet: '按日期汇总', startCol: 0, startRow: 0, values: [['日期', '金额合计'], ['2024-01-01', 23], ['2024-01-02', 27], ['合计', 50]] })"),
    ("format-style A1:B4 加粗（不带 sheet）", "S.runTask('format-style', { range: 'A1:B4', style: { bold: true } })"),
    ("scroll-to A1:B4", "S.runTask('scroll-to', { range: 'A1:B4' })"),
]


def say(s):
    line = f"[{time.time() - T0:6.1f}s {time.strftime('%H:%M:%S')}] {s}"
    print(line[:600], flush=True)
    with open(OUT / "steps.log", "a", encoding="utf-8") as f:
        f.write(line + "\n")


def cputime_seconds(text):
    parts = text.strip().split(":")
    try:
        if len(parts) == 3: return int(parts[0]) * 3600 + float(parts[1]) * 60 + float(parts[2])
        if len(parts) == 2: return int(parts[0]) * 60 + float(parts[1])
        return float(parts[0])
    except Exception:
        return 0.0


def renderers(chrome_pid):
    out = subprocess.run(["ps", "-axo", "pid=,ppid=,rss=,cputime=,command="], capture_output=True, text=True).stdout
    rows = {}
    for line in out.splitlines():
        p = line.split(None, 4)
        if len(p) == 5 and p[1] == str(chrome_pid) and "--type=renderer" in p[4] and "--top-chrome-webui" not in p[4]:
            rows[int(p[0])] = (int(p[2]) / 1024, cputime_seconds(p[3]))
    return rows


def monitor(chrome_pid, stop):
    prev, prev_t, last_print = None, time.time(), 0
    with open(OUT / "monitor.csv", "w", encoding="utf-8") as f:
        f.write("elapsed_s,pid,rss_mb,cores\n")
        while not stop.is_set():
            now = time.time(); cur = renderers(chrome_pid); dt = now - prev_t
            for pid, (rss, cpu) in cur.items():
                cores = (cpu - prev[pid][1]) / dt if prev and pid in prev and dt > 0 else 0.0
                f.write(f"{now - T0:.1f},{pid},{rss:.0f},{cores:.2f}\n")
            f.flush()
            if now - last_print >= 2 or (prev is not None and set(cur) != set(prev)):
                desc = "；".join(f"pid {pid} 内存 {rss:.0f}MB {((cpu - prev[pid][1]) / dt if prev and pid in prev and dt > 0 else 0):.1f} 核" for pid, (rss, cpu) in cur.items())
                if armed.is_set() and prev is not None and set(cur) != set(prev):      # 浏览器启动、导航时的进程切换属正常，只在开始重放后报告
                    gone = set(prev) - set(cur); new = set(cur) - set(prev)
                    if gone: say(f"☆ 渲染类进程减少：{sorted(gone)}（多为浏览器的备用进程；页面是否崩溃以上面的崩溃事件为准）")
                    if new: say(f"页面侧新进程：{sorted(new)}")
                say(f"（进程）{desc or '没有任何页面侧渲染进程'}")
                last_print = now
            prev, prev_t = cur, now
            time.sleep(0.5)


class CrashWatcher(threading.Thread):
    def __init__(self, wsurl):
        super().__init__(daemon=True)
        self.ws = create_connection(wsurl, timeout=1800); self.crashed_at = None

    def run(self):
        try:
            self.ws.send(json.dumps({"id": 1, "method": "Inspector.enable", "params": {}}))
            while True:
                m = json.loads(self.ws.recv())
                meth = m.get("method")
                if meth == "Inspector.targetCrashed":
                    self.crashed_at = time.time(); say("★★★★ 浏览器报告：页面已崩溃（Inspector.targetCrashed）")
                elif meth and meth.startswith("Inspector."):
                    say(f"浏览器事件：{meth} {json.dumps(m.get('params', {}), ensure_ascii=False)[:200]}")
        except Exception as e:
            say(f"崩溃监视结束：{type(e).__name__} {str(e)[:100]}")


def step_js(expr):
    return ("(async () => {\n" + "const S = window.__SHEETPI__; const api = S.api; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));\n" +
            "const t0 = performance.now(); let r;\ntry { r = await (" + expr + "); } catch (e) { r = { error: String((e && e.message) || e).slice(0, 300) }; }\n"
            "const ms = Math.round(performance.now() - t0);\nconst s = JSON.stringify(r, (k, v) => (typeof v === 'string' && v.length > 220 ? v.slice(0, 220) + '…' : v));\n"
            "let heap = null; try { heap = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null; } catch (e) {}\n"
            "return { ms, heapMB: heap, result: s.length > 420 ? s.slice(0, 420) + '…' : s };\n})()")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "steps.log").write_text("", encoding="utf-8")
    only = [int(a) for a in sys.argv[1:] if a.isdigit()]
    chrome, sess = launch_chrome(prefix="crash_replay")
    stop = threading.Event()
    armed.set()
    try:
        if not sess.open_app():
            sys.exit("页面未就绪")
        port = next(a for a in chrome.args if a.startswith("--remote-debugging-port=")).split("=")[1]
        page = next(t for t in json.load(LOCAL_OPENER.open(f"http://127.0.0.1:{port}/json", timeout=10)) if t["type"] == "page")
        cw = CrashWatcher(page["webSocketDebuggerUrl"]); cw.start()
        threading.Thread(target=monitor, args=(chrome.pid, stop), daemon=True).start()
        time.sleep(1.2)
        armed.set()
        say(f"载入数据：{json.dumps(sess.ev(js('return await ' + LOAD + ';')), ensure_ascii=False)}")
        for i, (label, expr) in enumerate(STEPS, 1):
            if only and i not in only:
                continue
            t = time.time()
            try:
                out = sess.ev(step_js(expr)); ok = True
            except Exception as e:
                out, ok = f"{type(e).__name__}: {str(e)[:160]}", False
            say(f"第 {i:2d} 步 {label} → {json.dumps(out, ensure_ascii=False) if ok else '没有响应（' + out + '）'}")
            time.sleep(1.5)
            try:
                alive = sess.ev("document.querySelectorAll('.agent-msg').length + '|' + Math.round(performance.now())"); say(f"       页面仍响应：{alive}")
            except Exception as e:
                say(f"       页面已不响应：{type(e).__name__}: {str(e)[:100]}")
            if cw.crashed_at:
                say("页面已崩溃，停止重放。"); break
        for k in range(10):                                    # 全部步骤结束后再观察 20 秒
            time.sleep(2)
            if k % 5 == 4:
                say("收尾观察中…" + ("（页面已崩溃）" if cw.crashed_at else ""))
        say("结论：" + ("页面在重放过程中崩溃" if cw.crashed_at else "本次重放没有复现崩溃"))
    finally:
        stop.set(); time.sleep(0.6); dispose(sess)


if __name__ == "__main__":
    main()
