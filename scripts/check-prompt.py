#!/usr/bin/env python3
"""验证设置里的系统提示词：可查看、可追加指令、注入生效。"""
import base64, json, socket, subprocess, tempfile, time, urllib.request
from websocket import create_connection

URL = "http://localhost:5188/"
_s = socket.socket(); _s.bind(("127.0.0.1", 0)); port = _s.getsockname()[1]; _s.close()
profile = tempfile.mkdtemp(prefix="sheetx-prompt-")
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
        if r.get("exceptionDetails"): raise RuntimeError(json.dumps(r["exceptionDetails"], ensure_ascii=False)[:1500])
        return r["result"].get("value")
    send("Page.enable"); send("Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 900, "deviceScaleFactor": 2, "mobile": False})
    send("Page.navigate", {"url": URL})
    for _ in range(40):
        time.sleep(0.4)
        try:
            if ev("typeof window.__SHEETX__ === 'object' && !!window.__SHEETX__.api"): break
        except Exception: pass

    print("view:", ev("""(async () => {
      [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title') === '设置')?.click();
      await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.settings-tab')].find(b => b.textContent.trim() === 'AI')?.click();
      await new Promise(r => setTimeout(r, 300));
      const ta = document.querySelector('.ai-custom');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '我是财务，金额统一用万元；回答控制在 3 行内。');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 400));
      const details = document.querySelector('.ai-prompt-view');
      details?.setAttribute('open', '');
      await new Promise(r => setTimeout(r, 200));
      const pre = details?.querySelector('pre')?.textContent ?? '';
      return {
        group: [...document.querySelectorAll('.ai-settings .settings-group-title')].map(x => x.textContent),
        value: ta?.value,
        hasRole: pre.includes('表格操作助手'),
        hasManual: pre.includes('SheetX 能力手册') && pre.includes('元数据在哪里'),
        hasCustom: pre.includes('金额统一用万元'),
      };
    })()"""))
    ev("document.querySelector('.ai-prompt-view')?.scrollIntoView({ block: 'center' })")
    time.sleep(0.4)
    r = send("Page.captureScreenshot", {"format": "png"})
    open("prototype/ai-prompt.png", "wb").write(base64.b64decode(r["data"]))

    print("inject:", ev("""(async () => {
      const S = window.__SHEETX__;
      let captured = null;
      S.agentMock = async (opts) => { captured = opts.messages; return { choices: [{ message: { role: 'assistant', content: '好的。' } }] }; };
      document.querySelector('.settings-close')?.click();
      await new Promise(r => setTimeout(r, 200));
      document.querySelector('button[aria-label="打开 AI 侧边栏"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '这张表怎么样');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      document.querySelector('.agent-composer .agent-btn.primary')?.click();
      for (let i = 0; i < 30 && !captured; i++) await new Promise(r => setTimeout(r, 100));
      const sys = (captured ?? []).filter(m => m.role === 'system').map(m => String(m.content ?? '')).join('\\n');
      delete S.agentMock;
      return { hasCustom: sys.includes('金额统一用万元'), len: sys.length };
    })()"""))
finally:
    chrome.terminate()
