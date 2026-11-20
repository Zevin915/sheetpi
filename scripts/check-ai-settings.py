#!/usr/bin/env python3
"""AI 设置页与头像冒烟：打开设置 AI 页、检查控件、头像入口、侧栏连接状态。"""
import base64, json, socket, subprocess, tempfile, time, urllib.request
from websocket import create_connection

URL = "http://localhost:5188/"
_s = socket.socket(); _s.bind(("127.0.0.1", 0)); port = _s.getsockname()[1]; _s.close()
profile = tempfile.mkdtemp(prefix="sheetx-ai-set-")
chrome = subprocess.Popen([
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "--headless=new", "--no-sandbox", "--disable-gpu", "--window-size=1440,900",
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
    ws = create_connection(ws_url, timeout=30)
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
        if r.get("exceptionDetails"): raise RuntimeError(json.dumps(r["exceptionDetails"], ensure_ascii=False)[:1200])
        return r["result"].get("value")
    def shot(path):
        r = send("Page.captureScreenshot", {"format": "png"})
        open(path, "wb").write(base64.b64decode(r["data"]))
    send("Page.enable"); send("Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 900, "deviceScaleFactor": 2, "mobile": False})
    send("Page.navigate", {"url": URL})
    for _ in range(40):
        time.sleep(0.4)
        try:
            if ev("typeof window.__SHEETX__ === 'object' && !!window.__SHEETX__.api"): break
        except Exception: pass

    print("settings:", ev("""(async () => {
      document.querySelector('button[title="设置"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.settings-tab')].find(b => b.textContent.trim() === 'AI')?.click();
      await new Promise(r => setTimeout(r, 300));
      return {
        hasPane: !!document.querySelector('.ai-settings'),
        nickname: document.querySelector('.ai-nickname')?.value,
        conn: document.querySelector('.ai-conn')?.textContent,
        groups: [...document.querySelectorAll('.ai-settings .settings-group-title')].map(x => x.textContent),
        hues: document.querySelectorAll('.ai-hue').length,
      };
    })()"""))
    shot("prototype/ai-settings.png")

    print("avatar:", ev("""(async () => {
      document.querySelector('.settings-close')?.click();
      await new Promise(r => setTimeout(r, 200));
      document.querySelector('.ai-avatar-btn')?.click();
      await new Promise(r => setTimeout(r, 300));
      return { tab: [...document.querySelectorAll('.settings-tab.on')].map(x => x.textContent)[0] ?? null, pane: !!document.querySelector('.ai-settings') };
    })()"""))

    print("sidebar:", ev("""(async () => {
      document.querySelector('.settings-close')?.click();
      await new Promise(r => setTimeout(r, 150));
      document.querySelector('button[aria-label="打开 AI 侧边栏"]')?.click();
      await new Promise(r => setTimeout(r, 350));
      return { sub: document.querySelector('.agent-sub')?.textContent, dot: document.querySelector('.ai-avatar-dot')?.className };
    })()"""))
    shot("prototype/ai-avatar-head.png")
finally:
    chrome.terminate()
