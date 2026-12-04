#!/usr/bin/env python3
"""SheetPi 浏览器压测：导入 + 多工作簿 + 基本操作 + JS 堆观测。

前置：dev server 运行；先生成资产：
  python3 scripts/perf/make-large-xlsx.py --rows 100000 --cols 8
  .venv/bin/python3 scripts/perf/stress.py --rows 100000 --cols 8 --docs 3
"""
import argparse, json, os, shutil, socket, subprocess, tempfile, time, urllib.request
from websocket import create_connection

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default=os.environ.get("SHEETPI_URL", "http://localhost:5188/"))
    ap.add_argument("--rows", type=int, default=100_000)
    ap.add_argument("--cols", type=int, default=8)
    ap.add_argument("--docs", type=int, default=1)
    ap.add_argument("--out", default="")
    ap.add_argument("--sort", action="store_true", help="额外测一次全表升序排序（大数据可能很慢）")
    args = ap.parse_args()
    asset = f"/test-assets/perf-{args.rows}x{args.cols}.xlsx"
    sock = socket.socket(); sock.bind(("127.0.0.1", 0)); port = sock.getsockname()[1]; sock.close()
    profile = tempfile.mkdtemp(prefix="sheetpi-perf-")
    chrome = subprocess.Popen([
        CHROME, "--headless=new", "--no-sandbox", "--disable-gpu", "--mute-audio", "--window-size=1440,900",
        f"--remote-debugging-port={port}", "--no-first-run", f"--user-data-dir={profile}", "about:blank",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    ws = None
    try:
        time.sleep(2)
        info = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json"))
        ws_url = next(t["webSocketDebuggerUrl"] for t in info if t["type"] == "page")
        ws = create_connection(ws_url, timeout=120)
        mid = [0]
        def send(method, params=None):
            mid[0] += 1
            ws.send(json.dumps({"id": mid[0], "method": method, "params": params or {}}))
            while True:
                m = json.loads(ws.recv())
                if m.get("id") == mid[0]:
                    if "error" in m: raise RuntimeError(f"{method}: {m['error']}")
                    return m["result"]
        def ev(expr, await_promise=True):
            r = send("Runtime.evaluate", {"expression": expr, "awaitPromise": await_promise, "returnByValue": True})
            if r.get("exceptionDetails"):
                raise RuntimeError(json.dumps(r["exceptionDetails"], ensure_ascii=False)[:2000])
            return r["result"].get("value")
        send("Page.enable")
        send("Runtime.enable")
        send("Page.navigate", {"url": args.url})
        for _ in range(60):
            time.sleep(.5)
            if ev("typeof window.__SHEETPI__ === 'object' && !!window.__SHEETPI__.api", False): break
        else: raise RuntimeError("page not ready")
        result = {"asset": asset, "rows": args.rows, "cols": args.cols, "docs": args.docs, "heap": {}, "open": [], "ops": {}}
        # 页面基线
        result["heap"]["baseline"] = ev("performance.memory ? performance.memory.usedJSHeapSize : null")
        # 获取一次源快照（每个文档加载同一源数据，避免重复下载影响 CPU 计时）
        t0 = time.time()
        result["import_ms"] = ev("""(async()=>{const t=performance.now();const r=await fetch('%s');if(!r.ok)throw new Error('缺少压测资产：'+r.url);const buf=await r.arrayBuffer();window.__PERF_BUF__=buf;window.__PERF_SNAP__=await window.__SHEETPI__.xlsxToSnapshot(buf);return Math.round(performance.now()-t)})()""" % asset)
        result["import_wall_ms"] = int((time.time() - t0) * 1000)
        # 多工作簿：每份独立 loadSnapshot
        for i in range(1, args.docs + 1):
            t = time.time()
            ev("""(async()=>{const S=window.__SHEETPI__;const n='perf-%d.xlsx';await S.loadSnapshot(window.__PERF_SNAP__,n,null);await new Promise(r=>setTimeout(r,250));return true})()""" % i)
            result["open"].append({"doc": i, "wall_ms": int((time.time() - t) * 1000), "tabs": ev("document.querySelectorAll('.doc-tab').length", False)})
            result["heap"][f"after_doc_{i}"] = ev("performance.memory ? performance.memory.usedJSHeapSize : null")
        # 基本操作：读取尺寸 / 选全表 / 滚动一次
        result["ops"] = ev("""(async()=>{const S=window.__SHEETPI__;const wb=S.api.getActiveWorkbook();const sh=wb.getActiveSheet();const t0=performance.now();const last=sh.getLastRow();const cols=sh.getLastColumn();sh.setActiveRange(sh.getRange(0,0,last+1,cols+1));const t1=performance.now();await new Promise(r=>setTimeout(r,300));return{lastRow:last,lastCol:cols,selectAll_ms:Math.round(t1-t0),display:String(sh.getRange(0,0).getDisplayValue())}})()""")
        if args.sort:
            t = time.time()
            result["ops"]["sort"] = ev("""(async()=>{const r=await window.__SHEETPI__.sortSelection('asc');return r})()""")
            result["ops"]["sort_wall_ms"] = int((time.time() - t) * 1000)
            result["heap"]["after_sort"] = ev("performance.memory ? performance.memory.usedJSHeapSize : null")
        result["heap"]["final"] = ev("performance.memory ? performance.memory.usedJSHeapSize : null")
        result["ok"] = True
        out = args.out or f"/tmp/sheetpi-perf-{args.rows}x{args.cols}-{args.docs}docs.json"
        with open(out, "w") as f: json.dump(result, f, ensure_ascii=False, indent=2)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        print("saved", out)
    finally:
        try:
            if ws: ws.close()
        except Exception: pass
        chrome.terminate()
        try: chrome.wait(timeout=5)
        except Exception: chrome.kill()
        # 只删本次自己建的浏览器配置目录；调试时 SHEETPI_KEEP_PROFILE=1 保留
        if not os.environ.get("SHEETPI_KEEP_PROFILE"):
            shutil.rmtree(profile, ignore_errors=True)

if __name__ == "__main__":
    main()
