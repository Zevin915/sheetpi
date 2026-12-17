#!/usr/bin/env python3
"""PV2-9 WPS 对拍产件：CDP 驱动 SheetPi 生成带 pv2 功能的 xlsx（页字段/值显示方式/计算字段/分组）。
产物写 temp/pv29-wps/（gitignored）。跑法：SHEETPI_URL=http://localhost:5198/ /usr/bin/python3 scripts/make-pv29-wps-artifacts.py
"""
import base64
import json
import os
import socket
import subprocess
import tempfile
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "temp", "pv29-wps")
URL = os.environ.get("SHEETPI_URL", "http://localhost:5198/")

_sock = socket.socket()
_sock.bind(("127.0.0.1", 0))
port = _sock.getsockname()[1]
_sock.close()
profile = tempfile.mkdtemp(prefix="sheetpi-pv29-")
_chrome_cands = [
    os.environ.get("SHEETPI_CHROME"),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    "/usr/bin/google-chrome",
]
_chrome_bin = next((c for c in _chrome_cands if c and os.path.exists(c)), _chrome_cands[1])
chrome = subprocess.Popen([
    _chrome_bin,
    "--headless=new", "--no-sandbox", "--disable-gpu", "--mute-audio",
    "--window-size=1440,900", f"--remote-debugging-port={port}",
    "--no-first-run", "--remote-allow-origins=*", f"--user-data-dir={profile}", "about:blank",
], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

from websocket import create_connection  # noqa: E402

info = None
for _ in range(30):
    time.sleep(0.5)
    try:
        info = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json"))
        break
    except Exception:
        pass
if not info:
    raise RuntimeError("Chrome 调试端口未就绪")
ws_url = next(t["webSocketDebuggerUrl"] for t in info if t["type"] == "page")
ws = create_connection(ws_url, timeout=60)
mid = 0


def send(method, **params):
    global mid
    mid += 1
    ws.send(json.dumps({"id": mid, "method": method, "params": params}))
    while True:
        msg = json.loads(ws.recv())
        if msg.get("id") == mid:
            if "error" in msg:
                raise RuntimeError(f"{method}: {msg['error']}")
            return msg.get("result", {})


def navigate(url):
    send("Page.enable")
    send("Page.navigate", url=url)
    time.sleep(4)


def evaljs(expr):
    r = send("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True, timeout=120000)
    return r.get("result", {}).get("value")


PV2_DATA_JS = """
  const rows = [
    ['区域', '产品', '季度', '销售额'],
    ['东区', '甲', 'Q1', 100], ['东区', '乙', 'Q2', 200], ['东区', '甲', 'Q1', 50],
    ['西区', '甲', 'Q1', 70], ['西区', '乙', 'Q2', 80], ['西区', '甲', 'Q2', 150],
    ['东区', '乙', 'Q2', 30], ['西区', '乙', 'Q1', 60], ['东区', '甲', 'Q2', 120],
    ['西区', '甲', 'Q1', 90], ['东区', '乙', 'Q1', 110],
  ];
  ws.getRange(0, 0, rows.length, 4).setValues(rows);
  await new Promise(r => setTimeout(r, 500));
"""

DATE_DATA_JS = """
  const serial = (y, m, d) => Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
  const rows = [
    ['日期', '数量'],
    [serial(2026, 1, 5), 100], [serial(2026, 1, 20), 200], [serial(2026, 2, 11), 300],
    [serial(2026, 3, 2), 400], [serial(2026, 3, 31), 500], [serial(2026, 4, 18), 600],
  ];
  ws.getRange(0, 0, rows.length, 2).setValues(rows);
  ws.getRange(1, 0, rows.length - 1, 1).setNumberFormat('yyyy-mm-dd');
  await new Promise(r => setTimeout(r, 500));
"""

SAVE_JS = """
  try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
  let captured = null;
  const origCreate = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
  const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
  saveBtn?.click();
  await new Promise(r => setTimeout(r, 700));
  const okBtn = document.querySelector('.modal-mask .modal-actions button.primary') || document.querySelector('.modal-mask .modal-actions button:last-child');
  okBtn?.click();
  for (let i = 0; i < 80 && !captured; i++) await new Promise(r => setTimeout(r, 250));
  URL.createObjectURL = origCreate;
  let b64 = null;
  if (captured) {
    const ab = await captured.arrayBuffer();
    const u8 = new Uint8Array(ab);
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    b64 = btoa(s);
  }
  return { b64 };
"""

CLOSE_ALL_JS = """
  const S = window.__SHEETPI__;
  for (const d of S.docs()) {
    try {
      const p = S.closeDoc(d.key);
      await new Promise(r => setTimeout(r, 350));
      const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
      discard?.click();
      await Promise.race([p, new Promise(r => setTimeout(r, 800))]);
    } catch (e) {}
  }
  await new Promise(r => setTimeout(r, 500));
"""

OPEN_JS = """
""" + CLOSE_ALL_JS + """
  const snap0 = await S.getSnapshot();
  const { __pivotDefs: _d0, __pivotUnitId: _u0, __pivots: _p0, __pivotRaw: _r0, __pivotEdited: _e0, ...snap } = snap0;
  await S.loadSnapshot({ ...snap, id: 'pv29-' + Date.now() + Math.floor(Math.random() * 999) }, '__NAME__', null);
  await new Promise(r => setTimeout(r, 700));
  const wb = S.api.getActiveWorkbook();
  const ws = wb.getActiveSheet();
  const srcName = ws.getSheetName();
"""

APPLY_PANEL_JS = """
  const applyBtn = [...(document.querySelector('.pivot-field-panel')?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === '应用');
  applyBtn?.click();
  let applied = false;
  for (let i = 0; i < 16; i++) {
    await new Promise(r => setTimeout(r, 250));
    if ((document.querySelector('.toast')?.textContent ?? '').includes('已更新透视表')) { applied = true; break; }
  }
  await new Promise(r => setTimeout(r, 400));
"""


def build(name, body):
    js = "(async () => {" + OPEN_JS.replace("__NAME__", name) + body + SAVE_JS + "})()"
    r = send("Runtime.evaluate", expression=js, returnByValue=True, awaitPromise=True)
    if "exceptionDetails" in r:
        det = r["exceptionDetails"]
        raise RuntimeError(f"{name}: JS 异常 {json.dumps(det, ensure_ascii=False)[:400]}")
    val = r.get("result", {}).get("value")
    if not isinstance(val, dict) or not val.get("b64"):
        raise RuntimeError(f"{name}: 保存失败 {str(val)[:200]}")
    outp = os.path.join(OUT, name)
    with open(outp, "wb") as f:
        f.write(base64.b64decode(val["b64"]))
    print(f"ok {name}: {len(val['b64'])} b64 chars -> {outp}")
    return val


def main():
    navigate(URL)
    os.makedirs(OUT, exist_ok=True)

    # A 页字段会话表：创建（filters=季度）→ 工具条下拉选 Q1 → 保存
    body_a = PV2_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:D12', rows: ['区域'], cols: [], filters: ['季度'],
        values: [{ field: '销售额', agg: 'sum' }], name: 'PivotTablePV29P',
      });
      await new Promise(r => setTimeout(r, 600));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      await new Promise(r => setTimeout(r, 1400));
      const sel = document.querySelector('.pivot-sel-bar .pivot-page-select');
      if (!sel) throw new Error('page select 不存在');
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(sel, 'Q1');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      let picked = false;
      for (let i = 0; i < 16; i++) {
        await new Promise(r => setTimeout(r, 250));
        if ((document.querySelector('.toast')?.textContent ?? '').includes('已更新透视表')) { picked = true; break; }
      }
      await new Promise(r => setTimeout(r, 400));
"""
    build("pv29-page-session.xlsx", body_a)

    # B 值显示方式：区域×季度 sum → 值芯片 percentOfTotal → 应用
    body_b = PV2_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:D12', rows: ['区域'], cols: ['季度'],
        values: [{ field: '销售额', agg: 'sum' }], name: 'PivotTablePV29S',
      });
      await new Promise(r => setTimeout(r, 600));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1400));
      [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板')?.click();
      await new Promise(r => setTimeout(r, 600));
      const sdaSel = document.querySelector('.pivot-field-panel .pivot-sda-select');
      if (!sdaSel) throw new Error('sda select 不存在');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
      setter.call(sdaSel, 'percentOfTotal');
      sdaSel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 600));
""" + APPLY_PANEL_JS
    build("pv29-sda-session.xlsx", body_b)

    # C 计算字段：区域×季度 sum → 面板 + 计算字段（提成=销售额*0.1）→ 值区 → 应用
    body_c = PV2_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:D12', rows: ['区域'], cols: ['季度'],
        values: [{ field: '销售额', agg: 'sum' }], name: 'PivotTablePV29C',
      });
      await new Promise(r => setTimeout(r, 600));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1400));
      [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板')?.click();
      await new Promise(r => setTimeout(r, 600));
      const panel = document.querySelector('.pivot-field-panel');
      panel?.querySelector('.pivot-calc-add')?.click();
      await new Promise(r => setTimeout(r, 400));
      const editor = panel?.querySelector('.pivot-calc-editor');
      const setVal = (input, v) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, v);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal(editor?.querySelector('[data-calc-input="name"]'), '提成');
      setVal(editor?.querySelector('[data-calc-input="formula"]'), '销售额*0.1');
      await new Promise(r => setTimeout(r, 400));
      editor?.querySelector('.pivot-calc-editor-actions button.primary')?.click();
      await new Promise(r => setTimeout(r, 400));
      const calcChip = panel?.querySelector('[data-calc-field="提成"]');
      if (!calcChip) throw new Error('calc chip 不存在');
      calcChip.click();
      await new Promise(r => setTimeout(r, 400));
      const pops = [...document.querySelectorAll('.popover')];
      const pop = pops[pops.length - 1];
      const sumBtn = pop ? [...pop.querySelectorAll('button')].find(b => b.textContent === '求和') : null;
      sumBtn?.click();
      await new Promise(r => setTimeout(r, 400));
""" + APPLY_PANEL_JS
    build("pv29-calc-session.xlsx", body_c)

    # D 数值分组：行=销售额 count → 菜单数值分组 0/50/200 → 应用
    body_d = PV2_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:D12', rows: ['销售额'], cols: [],
        values: [{ field: '销售额', agg: 'count' }], name: 'PivotTablePV29GN',
      });
      await new Promise(r => setTimeout(r, 600));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1400));
      [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板')?.click();
      await new Promise(r => setTimeout(r, 600));
      const panel = document.querySelector('.pivot-field-panel');
      const chips = [...(panel?.querySelectorAll('.field-chip-btn') ?? [])];
      chips[3]?.click();
      await new Promise(r => setTimeout(r, 400));
      let pop = [...document.querySelectorAll('.popover')].pop();
      pop?.querySelector('[data-testid="pivot-group-numeric-open"]')?.click();
      await new Promise(r => setTimeout(r, 400));
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const setNum = (testid, val) => {
        const input = [...document.querySelectorAll('.popover input[data-testid]')].find((i) => i.getAttribute('data-testid') === testid);
        if (!input) return false;
        setter.call(input, String(val)); input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      };
      setNum('pivot-group-start', 0); setNum('pivot-group-step', 50); setNum('pivot-group-end', 200);
      await new Promise(r => setTimeout(r, 400));
      pop = [...document.querySelectorAll('.popover')].pop();
      pop?.querySelector('[data-testid="pivot-group-apply"]')?.click();
      await new Promise(r => setTimeout(r, 500));
""" + APPLY_PANEL_JS
    build("pv29-group-numeric.xlsx", body_d)

    # E 日期分组：日期(序列数+yyyy-mm-dd) 行 → 菜单按月 → 应用
    body_e = DATE_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:B7', rows: ['日期'], cols: [],
        values: [{ field: '数量', agg: 'sum' }], name: 'PivotTablePV29GD',
      });
      await new Promise(r => setTimeout(r, 600));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1400));
      [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板')?.click();
      await new Promise(r => setTimeout(r, 600));
      const panel = document.querySelector('.pivot-field-panel');
      const chips = [...(panel?.querySelectorAll('.field-chip-btn') ?? [])];
      chips[0]?.click();
      await new Promise(r => setTimeout(r, 400));
      const pop = [...document.querySelectorAll('.popover')].pop();
      pop?.querySelector('[data-testid="pivot-group-months"]')?.click();
      await new Promise(r => setTimeout(r, 500));
""" + APPLY_PANEL_JS
    build("pv29-group-date.xlsx", body_e)


if __name__ == "__main__":
    main()
