"""SheetPi 装机版助手端到端驱动（local-qwen4 / DeepSeek 共用）。CDP 连接每次调用重建。"""
import base64, json, os, re, subprocess, time, urllib.request
from websocket import create_connection, setdefaulttimeout

setdefaulttimeout(60)
OUT = r"C:\Users\34974\orca\workspaces\sheetpi\sheetpi-pv2\docs\feedback-1218-assets"
_tmp_ws = None
_tmp_mid = [0]

def _conn():
    global _tmp_ws, _tmp_mid
    if _tmp_ws is None:
        targets = json.load(urllib.request.urlopen("http://127.0.0.1:9222/json", timeout=10))
        pages = [t for t in targets if t["type"] == "page"]
        pick = None
        for t in pages:
            if "tauri.localhost" in t.get("url", ""):
                pick = t
                break
        if pick is None:
            pick = pages[0] if pages else None
        if pick is None:
            raise RuntimeError("no page target")
        _tmp_ws = create_connection(pick["webSocketDebuggerUrl"], timeout=90)
        _tmp_mid = [0]
        # 会话级放行剪贴板权限（WebView2 的权限弹窗会挡死页面；每次重连都放）
        try:
            _tmp_ws.send(json.dumps({"id": "perm", "method": "Browser.grantPermissions", "params": {"permissions": ["clipboardReadWrite", "clipboardSanitizedWrite"]}}))
            time.sleep(0.3)
        except Exception:
            pass
    return _tmp_ws, _tmp_mid

def send(method, params=None):
    ws, mid = _conn()
    mid[0] += 1
    ws.send(json.dumps({"id": mid[0], "method": method, "params": params or {}}))
    while True:
        m = json.loads(ws.recv())
        if m.get("id") == mid[0]:
            if "error" in m:
                raise RuntimeError(f"{method}: {m['error']}")
            return m.get("result")

def js(expr):
    r = send("Runtime.evaluate", {"expression": expr, "awaitPromise": True, "returnByValue": True})
    exc = r.get("exceptionDetails")
    if exc:
        return {"__exc": (exc.get("exception", {}).get("description") or str(exc))[:500]}
    return r.get("result", {}).get("value")

def shot(name):
    r = send("Page.captureScreenshot", {"format": "png"})
    path = os.path.join(OUT, name)
    with open(path, "wb") as f:
        f.write(base64.b64decode(r["data"]))
    print("shot:", path)
    return path

def _addr_once():
    return (js("document.querySelector('.fb-addr')?.textContent ?? ''") or "").strip()

def _formula_once():
    return (js("document.querySelector('.fb-formula-input')?.value ?? ''") or "")

def settle(samples=2, gap=0.45, cap=8.0):
    t0 = time.time()
    prev = None
    stable = 0
    while time.time() - t0 < cap:
        cur = (_addr_once(), _formula_once())
        if cur == prev:
            stable += 1
            if stable >= samples:
                return cur
        else:
            stable = 0
        prev = cur
        time.sleep(gap)
    return prev or ("", "")

def parse_addr(a):
    m = re.match(r"([A-Z]+)(\d+)", (a or "").strip())
    if not m:
        return None
    col = 0
    for ch in m.group(1):
        col = col * 26 + (ord(ch) - 64)
    return int(m.group(2)), col

def raw_click(x, y):
    send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": int(x), "y": int(y), "button": "left", "clickCount": 1})
    send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": int(x), "y": int(y), "button": "left", "clickCount": 1})

def key(k, code, vk):
    send("Input.dispatchKeyEvent", {"type": "rawKeyDown", "key": k, "code": code, "windowsVirtualKeyCode": vk})
    send("Input.dispatchKeyEvent", {"type": "keyUp", "key": k, "code": code, "windowsVirtualKeyCode": vk})

GEO = {"ox": None, "oy": None}

def canvas_origin():
    r = js("""(() => {
      const cs = [...document.querySelectorAll('#univer-container canvas')].map(c => c.getBoundingClientRect());
      cs.sort((a, b) => b.width - a.width);
      return cs.length ? { left: cs[0].left, top: cs[0].top } : null;
    })()""")
    return r

def calibrate_a1():
    rect = canvas_origin()
    GEO["ox"] = rect["left"] + 110
    GEO["oy"] = rect["top"] + 70
    for _ in range(6):
        raw_click(GEO["ox"] + 36, GEO["oy"] + 12)
        a = parse_addr(settle()[0])
        if a:
            GEO["ox"] += (1 - a[1]) * 72
            GEO["oy"] += (1 - a[0]) * 24
            if a == (1, 1):
                return True
    return False

def cell_value(row, col):
    """画布点选读格（可视区内）；键盘导航由调用方用 walk 完成。"""
    for _ in range(4):
        raw_click(GEO["ox"] + (col - 1) * 72 + 36, GEO["oy"] + (row - 1) * 24 + 12)
        a = parse_addr(settle()[0])
        if a == (row, col):
            return settle()[1]
        if a:
            GEO["ox"] += (col - a[1]) * 72
            GEO["oy"] += (row - a[0]) * 24
    return None

def walk_and_read(path):
    """path: [(dir, n)] dir in 'RLUD'；从当前选区走，返回 (addr, formula)。"""
    mapping = {"L": ("ArrowLeft", "ArrowLeft", 37), "R": ("ArrowRight", "ArrowRight", 39), "U": ("ArrowUp", "ArrowUp", 38), "D": ("ArrowDown", "ArrowDown", 40)}
    for d, n in path:
        k, code, vk = mapping[d]
        for _ in range(n):
            key(k, code, vk)
            time.sleep(0.12)
    return settle(samples=3, gap=0.5, cap=9.0)

def blur_focus():
    js("document.activeElement && document.activeElement.blur(); 1")

def read_cell_abs(row, col, tries=2):
    """绝对定位读格：先读当前选区地址，算键位移走到目标；地址对不上再校正重试。"""
    blur_focus()
    for t in range(tries + 1):
        a = parse_addr(settle(samples=2)[0])
        if not a:
            continue
        cur_r, cur_c = a
        path = []
        if col > cur_c:
            path.append(("R", col - cur_c))
        elif col < cur_c:
            path.append(("L", cur_c - col))
        if row > cur_r:
            path.append(("D", row - cur_r))
        elif row < cur_r:
            path.append(("U", cur_r - row))
        if not path:
            return settle()[1]
        a2, f = walk_and_read(path)
        got = parse_addr(a2)
        if got == (row, col):
            return f
    return None

def active_sheet_name():
    return js("""(() => {
      const leaves = [...document.querySelectorAll('#univer-container *')].filter(e => !e.children.length);
      const names = ['Sheet1', '汇总表', '数据透视表'];
      let best = null;
      for (const e of leaves) {
        const t = e.textContent.trim();
        if (!names.some(n => t === n || t.startsWith('数据透视表') && n === '数据透视表')) continue;
        let n = e;
        for (let i = 0; i < 4 && n; i++) {
          const bg = getComputedStyle(n).backgroundColor;
          if (bg && bg !== 'rgba(0, 0, 0, 0)') { if (!best || i <= best.i) best = { t, bg, i, el: e }; break; }
          n = n.parentElement;
        }
      }
      return best ? best.t : null;
    })()""")

def goto_sheet(name):
    for attempt in range(3):
        if active_sheet_name() == name:
            return True
        r = js("""(() => {
          const leaves = [...document.querySelectorAll('#univer-container *')].filter(e => !e.children.length);
          const el = leaves.find(e => e.textContent.trim() === %s);
          if (!el) return null;
          const b = el.getBoundingClientRect();
          return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        })()""" % json.dumps(name))
        if r and r.get("x") is not None:
            raw_click(r["x"], r["y"])
            time.sleep(2)
    return active_sheet_name() == name


def ensure_sidebar():
    r = js("!!document.querySelector('.agent-sidebar')")
    if not r:
        js("""(() => { document.querySelector('button[aria-label="打开智能侧边栏"]')?.click(); return 1; })()""")
        time.sleep(1.2)
    return bool(js("!!document.querySelector('.agent-sidebar')"))

def set_mode(target):
    """target: 'auto' / 'approve'；点 .agent-status-mode 循环切换。"""
    cls_map = {"auto": "auto", "approve": "approve", "ask": "ask"}
    for _ in range(4):
        cur = js("""(() => {
          const mb = document.querySelector('.agent-status-mode');
          return mb ? (mb.classList.contains('auto') ? 'auto' : mb.classList.contains('approve') ? 'approve' : 'ask') : '';
        })()""")
        if cur == target:
            return True
        js("""(() => { document.querySelector('.agent-status-mode')?.click(); return 1; })()""")
        time.sleep(0.35)
    return False

def sidebar_dump():
    return js("""(() => {
      const sb = document.querySelector('.agent-sidebar');
      return {
        open: !!sb,
        msgs: sb ? sb.querySelectorAll('.agent-msg, [class*=msg]').length : 0,
        classes: sb ? [...new Set([...sb.querySelectorAll('*')].map(e => e.className).filter(c => typeof c === 'string' && c.startsWith('agent-')))].slice(0, 40) : [],
      };
    })()""")

def send_message(text, max_wait=240, expect_confirm=False):
    """发消息并等模型回完（消息文本稳定 + 无流式指示）；出现确认卡时返回 confirm 标记，由调用方决定点不点。"""
    r = js("""(() => {
      const ta = document.querySelector('.agent-inputbox textarea');
      if (!ta) return { err: 'no textarea' };
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, %s);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      setTimeout(() => document.querySelector('.agent-composer .agent-btn.primary')?.click(), 150);
      return { sent: true, at: Date.now() };
    })()""" % json.dumps(text))
    if r and r.get("err"):
        return r
    n_before = _msg_count()
    t0 = time.time()
    confirm_seen = False
    prev_text = None
    stable = 0
    saw_new = False
    while time.time() - t0 < max_wait:
        if _msg_count() > n_before:
            saw_new = True
        st = js("""(() => {
          const sb = document.querySelector('.agent-sidebar');
          const confirmEl = sb?.querySelector('.agent-confirm');
          const msgs = [...sb.querySelectorAll('.agent-msg')];
          const last = msgs[msgs.length - 1];
          const isAssistant = last ? last.className.includes('assistant') : false;
          const text = last ? (last.textContent || '').trim().replace(/^AI复制/, '') : '';
          return { text: text.slice(-700), cls: last ? last.className : '', isAssistant,
                   confirm: !!confirmEl,
                   confirmBtns: confirmEl ? [...confirmEl.querySelectorAll('button')].map(b => b.textContent.trim()) : [],
                   done: isAssistant && text && !text.includes('正在思考') };
        })()""")
        if st.get("confirm"):
            confirm_seen = True
            if expect_confirm:
                return { "confirm": True, "btns": st.get("confirmBtns"), "text": st.get("text") }
        if saw_new and st.get("done"):
            if st.get("text") == prev_text:
                stable += 1
                if stable >= 3:
                    return { "text": st.get("text"), "confirm": confirm_seen, "cls": st.get("cls") }
            else:
                stable = 0
            prev_text = st.get("text")
        time.sleep(1.0)
    return { "text": prev_text, "confirm": confirm_seen, "timeout": True, "sawNew": saw_new }

def _msg_count():
    r = js("(() => { const sb = document.querySelector('.agent-sidebar'); return sb ? sb.querySelectorAll('.agent-msg').length : 0; })()")
    return r if isinstance(r, int) else 0

def click_confirm(btn_text=None):
    r = js("""(() => {
      const c = document.querySelector('.agent-confirm');
      if (!c) return 'no card';
      const btns = [...c.querySelectorAll('button')];
      const b = btns.find(x => x.className.includes('primary')) || btns[btns.length - 1];
      b?.click();
      return b ? 'clicked: ' + b.textContent.trim() : 'no btn';
    })()""")
    print("confirm:", r)
    time.sleep(0.5)

def read_usage():
    return js("""(() => {
      const rows = JSON.parse(localStorage.getItem('sheetpi.ai.usage.v1') || '[]');
      const today = rows[rows.length - 1];
      return today ? { date: today.date, prompt: today.prompt, completion: today.completion, cacheHit: today.cacheHit, calls: today.calls } : null;
    })()""")

def paste_tsv(tsv, pid_hint="SheetPi"):
    """剪贴板粘贴：焦点在 A1（调用方先 calibrate_a1）。"""
    subprocess.run(["powershell", "-NoProfile", "-Command", f"Set-Clipboard -Value @'\n{tsv}\n'@"], check=True)
    time.sleep(0.6)
    ps = f"$w = Get-Process sheetpi | Select-Object -First 1; [Microsoft.VisualBasic.Interaction]::AppActivate($w.Id); [System.Windows.Forms.SendKeys]::SendWait('^v')"
    subprocess.run(["powershell", "-NoProfile", "-Command",
                    "Add-Type -AssemblyName Microsoft.VisualBasic; Add-Type -AssemblyName System.Windows.Forms; " + ps], check=True)
    time.sleep(3)
