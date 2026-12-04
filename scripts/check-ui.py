#!/usr/bin/env python3
"""侧边栏 + 元数据面板截图验证。"""
import base64, json, os, shutil, socket, subprocess, tempfile, time, urllib.request
from websocket import create_connection

URL = "http://localhost:5188/"
_s = socket.socket(); _s.bind(("127.0.0.1", 0)); port = _s.getsockname()[1]; _s.close()
profile = tempfile.mkdtemp(prefix="sheetpi-ui-")
chrome = subprocess.Popen([
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "--headless=new", "--no-sandbox", "--disable-gpu", "--mute-audio", "--window-size=1440,900",
    f"--remote-debugging-port={port}", "--no-first-run", f"--user-data-dir={profile}", "about:blank",
], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    info = None
    for _ in range(40):
        time.sleep(0.25)
        try:
            info = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json")); break
        except Exception: pass
    ws_url = next(t["webSocketDebuggerUrl"] for t in info if t["type"] == "page")
    ws = create_connection(ws_url, timeout=40)
    mid = {"v": 0}
    def send(method, params=None):
        mid["v"] += 1
        ws.send(json.dumps({"id": mid["v"], "method": method, "params": params or {}}))
        while True:
            msg = json.loads(ws.recv())
            if msg.get("id") == mid["v"]:
                if "error" in msg: raise RuntimeError(f"{method}: {msg['error']}")
                return msg["result"]
    def ev(expr):
        r = send("Runtime.evaluate", {"expression": expr, "awaitPromise": True, "returnByValue": True})
        if r.get("exceptionDetails"): raise RuntimeError(json.dumps(r["exceptionDetails"], ensure_ascii=False)[:1500])
        return r["result"].get("value")
    def shot(path):
        r = send("Page.captureScreenshot", {"format": "png"})
        open(path, "wb").write(base64.b64decode(r["data"]))
    send("Page.enable"); send("Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 900, "deviceScaleFactor": 2, "mobile": False})
    send("Page.navigate", {"url": URL})
    for _ in range(40):
        time.sleep(0.4)
        try:
            if ev("typeof window.__SHEETPI__ === 'object' && !!window.__SHEETPI__.api"): break
        except Exception: pass

    print("load:", ev("""(async () => {
      const S = window.__SHEETPI__;
      const buf = await fetch('/test-assets/test.xlsx').then(r => r.arrayBuffer());
      const snap = await S.xlsxToSnapshot(buf);
      await S.loadSnapshot(snap, 'test.xlsx', null);
      await new Promise(r => setTimeout(r, 1400));
      return S.api.getActiveWorkbook().getActiveSheet().getSheetName();
    })()"""))

    print("meta:", ev("""(async () => {
      document.querySelector('button[aria-label="打开工作簿结构"]')?.click();
      await new Promise(r => setTimeout(r, 500));
      return {
        open: !!document.querySelector('.meta-panel'),
        rows: document.querySelectorAll('.meta-row').length,
        text: document.querySelector('.meta-sub')?.textContent,
        firstField: document.querySelector('.meta-row:not(.head) .meta-name')?.textContent,
      };
    })()"""))
    shot("prototype/meta-panel.png")

    print("sidebar:", ev("""(async () => {
      document.querySelector('.meta-close')?.click();
      document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
      await new Promise(r => setTimeout(r, 400));
      return {
        open: !!document.querySelector('.agent-sidebar'),
        ctx: document.querySelector('.agent-ctx')?.textContent,
        metaOpen: !!document.querySelector('.meta-panel'),
      };
    })()"""))
    shot("prototype/sidebar-live.png")
finally:
    chrome.terminate()
    try:
        chrome.wait(timeout=5)
    except subprocess.TimeoutExpired:
        chrome.kill(); chrome.wait()
    # 只删本次自己建的浏览器配置目录（异常退出也走这里）；调试时 SHEETPI_KEEP_PROFILE=1 保留
    if not os.environ.get("SHEETPI_KEEP_PROFILE"):
        shutil.rmtree(profile, ignore_errors=True)
