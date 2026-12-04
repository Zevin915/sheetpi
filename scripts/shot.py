#!/usr/bin/env python3
"""给原型页面截图：chrome headless + CDP。"""
import base64, json, os, shutil, socket, subprocess, sys, tempfile, time, urllib.request
from websocket import create_connection

URL = sys.argv[1] if len(sys.argv) > 1 else "file:///Users/hz/project/xlsx/sheetpi/prototype/ai-sidebar.html"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/sheetpi-ai-sidebar.png"
JS = sys.argv[3] if len(sys.argv) > 3 else ""
W, H = 1440, 900

_s = socket.socket(); _s.bind(("127.0.0.1", 0)); port = _s.getsockname()[1]; _s.close()
profile = tempfile.mkdtemp(prefix="sheetpi-shot-")
chrome = subprocess.Popen([
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "--headless=new", "--no-sandbox", "--disable-gpu", "--mute-audio", f"--window-size={W},{H}",
    f"--remote-debugging-port={port}", "--no-first-run", f"--user-data-dir={profile}",
    "--force-device-scale-factor=2", "about:blank",
], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    info = None
    for _ in range(40):
        time.sleep(0.25)
        try:
            info = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json"))
            break
        except Exception:
            pass
    if not info:
        raise RuntimeError("调试端口未就绪")
    ws_url = next(t["webSocketDebuggerUrl"] for t in info if t["type"] == "page")
    ws = create_connection(ws_url, timeout=30)
    mid = {"v": 0}
    def send(method, params=None):
        mid["v"] += 1
        ws.send(json.dumps({"id": mid["v"], "method": method, "params": params or {}}))
        while True:
            msg = json.loads(ws.recv())
            if msg.get("id") == mid["v"]:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg["result"]
    send("Page.enable")
    send("Emulation.setDeviceMetricsOverride", {
        "width": W, "height": H, "deviceScaleFactor": 2, "mobile": False,
    })
    send("Page.navigate", {"url": URL})
    time.sleep(1.6)
    if JS:
        send("Runtime.evaluate", {"expression": JS, "awaitPromise": True})
        time.sleep(0.7)
    r = send("Page.captureScreenshot", {"format": "png", "captureBeyondViewport": False})
    with open(OUT, "wb") as f:
        f.write(base64.b64decode(r["data"]))
    print("saved", OUT, os.path.getsize(OUT))
finally:
    chrome.terminate()
    try:
        chrome.wait(timeout=5)
    except subprocess.TimeoutExpired:
        chrome.kill(); chrome.wait()
    # 只删本次自己建的浏览器配置目录（异常退出也走这里）；调试时 SHEETPI_KEEP_PROFILE=1 保留
    if not os.environ.get("SHEETPI_KEEP_PROFILE"):
        shutil.rmtree(profile, ignore_errors=True)
