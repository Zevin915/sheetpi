#!/usr/bin/env python3
"""验证 AI 手册与偏好注入：mock 捕获 messages，检查 system 前缀与环境块。"""
import json, os, shutil, socket, subprocess, tempfile, time, urllib.request
from websocket import create_connection

URL = "http://localhost:5188/"
_s = socket.socket(); _s.bind(("127.0.0.1", 0)); port = _s.getsockname()[1]; _s.close()
profile = tempfile.mkdtemp(prefix="sheetpi-manual-")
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
    send("Page.enable"); send("Page.navigate", {"url": URL})
    for _ in range(40):
        time.sleep(0.4)
        try:
            if ev("typeof window.__SHEETPI__ === 'object' && !!window.__SHEETPI__.api"): break
        except Exception: pass

    print(ev("""(async () => {
      const S = window.__SHEETPI__;
      let captured = null;
      S.agentMock = async (opts) => { captured = opts.messages; return { choices: [{ message: { role: 'assistant', content: '好的。' } }] }; };
      document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '这张表有什么');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      document.querySelector('.agent-composer .agent-btn.primary')?.click();
      for (let i = 0; i < 30 && !captured; i++) await new Promise(r => setTimeout(r, 100));
      const sys = (captured ?? []).filter(m => m.role === 'system').map(m => String(m.content ?? ''));
      const user = (captured ?? []).filter(m => m.role === 'user').map(m => String(m.content ?? '')).pop() ?? '';
      delete S.agentMock;
      return {
        count: (captured ?? []).length,
        hasManual: sys.some(x => x.includes('SheetPi 能力手册') && x.includes('元数据在哪里') && x.includes('接口与文档在哪里')),
        hasCommands: sys.some(x => x.includes('range.select') || x.includes('format.set')),
        hasPrefs: user.includes('[环境]') && user.includes('偏好='),
        env: user.slice(user.indexOf('[环境]')).slice(0, 160),
      };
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
