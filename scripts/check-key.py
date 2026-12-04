#!/usr/bin/env python3
"""验证 API Key 加密保存与刷新恢复。"""
import json, os, shutil, socket, subprocess, tempfile, time, urllib.request
from websocket import create_connection

URL = "http://localhost:5188/"
_s = socket.socket(); _s.bind(("127.0.0.1", 0)); port = _s.getsockname()[1]; _s.close()
profile = tempfile.mkdtemp(prefix="sheetpi-key-")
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
    def boot():
        send("Page.navigate", {"url": URL})
        for _ in range(40):
            time.sleep(0.4)
            try:
                if ev("typeof window.__SHEETPI__ === 'object' && !!window.__SHEETPI__.api"): return
            except Exception: pass
    send("Page.enable")
    boot()

    print("save:", ev("""(async () => {
      document.querySelector('button[title="设置"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.settings-tab')].find(b => b.textContent.trim() === '智能')?.click();
      await new Promise(r => setTimeout(r, 300));
      const inp = document.querySelector('.agent-key-input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(inp, 'sk-test-1234567890');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 900));
      const raw = localStorage.getItem('sheetpi.agent.key.v1');
      return { stored: !!raw, plain: raw ? raw.includes('sk-test') : null, remember: !!document.querySelector('.ai-key-row') };
    })()"""))

    # 刷新后恢复
    boot()
    print("restore:", ev("""(async () => {
      document.querySelector('button[title="设置"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.settings-tab')].find(b => b.textContent.trim() === '智能')?.click();
      await new Promise(r => setTimeout(r, 300));
      const v = document.querySelector('.agent-key-input')?.value ?? '';
      return { restored: v === 'sk-test-1234567890', len: v.length };
    })()"""))

    print("clear:", ev("""(async () => {
      [...document.querySelectorAll('.ai-eye')].find(b => b.textContent === '清除')?.click();
      await new Promise(r => setTimeout(r, 300));
      return { stored: !!localStorage.getItem('sheetpi.agent.key.v1'), value: document.querySelector('.agent-key-input')?.value ?? '' };
    })()"""))
finally:
    chrome.terminate()
    try:
        chrome.wait(timeout=5)
    except subprocess.TimeoutExpired:
        chrome.kill(); chrome.wait()
    # 只删本次自己建的浏览器配置目录（异常退出也走这里）；调试时 SHEETPI_KEEP_PROFILE=1 保留
    if not os.environ.get("SHEETPI_KEEP_PROFILE"):
        shutil.rmtree(profile, ignore_errors=True)
