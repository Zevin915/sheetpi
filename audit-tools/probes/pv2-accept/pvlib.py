#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""独立验收的浏览器探针库（透视 v2）：无头 Chrome + CDP，数据全部自造，不依赖 scripts/e2e.py 的段落。
每个场景脚本自建一个 Rig（独立 profile），跑完即关；断言只打印与计数，不改产品代码。
用法（在 worktree 根目录）：/usr/bin/python3 audit-tools/probes/pv2-accept/pvlib.py 无直接入口；由 s_*.py 场景导入。
"""
import base64
import datetime as dt
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from websocket import create_connection

def _find_chrome():
    env = os.environ.get("SHEETPI_CHROME")
    if env:
        return env
    cands = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
    ]
    for c in cands:
        if os.path.exists(c):
            return c
    return cands[0]


CHROME = _find_chrome()
URL = os.environ.get("SHEETPI_URL", "http://127.0.0.1:5271/")

OK = []
BAD = []


def check(cond, msg):
    (OK if cond else BAD).append(msg)
    print(("ok: " if cond else "FAIL: ") + msg)


def summary(name):
    print(f"\n[{name}] {len(OK)} ok / {len(BAD)} FAIL")
    fails = list(BAD)
    return len(OK), fails


# ---------------- 自造数据（与 e2e 的 11 行样例不同） ----------------
HEADER = ["季度", "区域", "产品", "销售额", "数量", "日期"]
RAW = [
    ("Q1", "东区", "甲", 120, 2, "2026-01-05"),
    ("Q1", "东区", "乙", 45, 3, "2026-01-20"),
    ("Q1", "西区", "甲", 230, 4, "2026-02-11"),
    ("Q2", "东区", "乙", 80, 1, "2026-02-25"),
    ("Q2", "西区", "甲", 45, 2, "2026-03-02"),
    ("Q2", "南区", "丙", 310, 5, "2026-03-18"),
    ("Q3", "东区", "甲", 95, 2, "2026-04-07"),
    ("Q3", "西区", "乙", 160, 3, "2026-04-22"),
    ("Q3", "南区", "丙", 20, 1, "2026-05-09"),
    ("Q4", "东区", "乙", 205, 4, "2026-05-25"),
    ("Q4", "西区", "甲", 130, 2, "2026-06-12"),
    ("Q4", "南区", "丙", 75, 3, "2026-06-28"),
]
EPOCH = dt.date(1899, 12, 30)


def serial(iso):
    y, m, d = (int(x) for x in iso.split("-"))
    return (dt.date(y, m, d) - EPOCH).days


DATA_JS = json.dumps([[serial(r[5]) if i == 5 else r[i] for i in range(6)] for r in RAW], ensure_ascii=False)
HEADER_JS = json.dumps(HEADER, ensure_ascii=False)


def agg(rows, key_idx, val_idx, fn="sum"):
    """独立 oracle：按 key 下标组聚合"""
    out = {}
    for r in rows:
        k = tuple(r[i] for i in key_idx)
        v = r[val_idx]
        if fn == "sum":
            out[k] = out.get(k, 0) + v
        elif fn == "count":
            out[k] = out.get(k, 0) + 1
        elif fn == "avg":
            out.setdefault(k, []).append(v)
        elif fn == "max":
            out[k] = max(out.get(k, -1e18), v)
        elif fn == "min":
            out[k] = min(out.get(k, 1e18), v)
    if fn == "avg":
        out = {k: sum(v) / len(v) for k, v in out.items()}
    return out


# ---------------- 页面内公共 JS（每个场景注入） ----------------
JS_COMMON = r"""
  const S = window.__SHEETPI__;
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const wb = () => S.api.getActiveWorkbook();
  const sh = (n) => n ? wb().getSheetByName(n) : wb().getActiveSheet();
  const D = (sheet, a1) => { const v = sheet.getRange(a1).getDisplayValue(); return v === null || v === undefined ? '' : String(v); };
  const V = (sheet, a1) => { const c = sheet.getRange(a1); let v = c.getValue(); return v === undefined ? null : v; };
  const gridOf = (sheet, r, c, rows, cols) => sheet.getRange(r, c, rows, cols).getDisplayValues().map(row => (row ?? []).map(v => v === null || v === undefined ? '' : String(v)));
  const toasts = () => [...document.querySelectorAll('.toast')].map(t => t.textContent);
  const waitToast = async (sub, n = 40) => { for (let i = 0; i < n; i++) { const t = toasts().find(x => x.includes(sub)); if (t) return t; await sleep(150); } return ''; };
  const bar = () => document.querySelector('.pivot-sel-bar');
  const waitBar = async (n = 30) => { for (let i = 0; i < n; i++) { if (bar()) return true; await sleep(150); } return false; };
  const barBtn = (text) => [...(bar()?.querySelectorAll('button') ?? [])].find(b => b.textContent === text);
  // 工具条先出、页字段下拉晚一拍才出：单独等它
  const waitPageSel = async (n = 40) => { for (let i = 0; i < n; i++) { const el = bar()?.querySelector('select.pivot-page-select'); if (el) return el; await sleep(150); } return null; };
  const panel = () => document.querySelector('.pivot-field-panel');
  // 重新选中表内某格（先点远处再点目标，保证选区真的变化），等工具条
  // 机器忙时旧工具条可能还没撤下：先等它消失（最多 1 s）再点目标，免得面板开在上一张表上
  const reselect = async (sheet, r, c) => { sheet.setActiveRange(sheet.getRange(40, 10, 1, 1)); await sleep(250); for (let i = 0; i < 20 && bar(); i++) await sleep(50); sheet.setActiveRange(sheet.getRange(r, c, 1, 1)); return waitBar(); };
  const openPanel = async () => { if (!bar()) return null; barBtn('字段面板')?.click(); for (let i = 0; i < 40 && !panel(); i++) await sleep(150); return panel(); };
  const closePanel = () => { const b = panel()?.querySelector('.pivot-panel-close'); b?.click(); };
  const chipEl = (name) => [...(panel()?.querySelectorAll('.field-chip-btn') ?? [])].find(b => b.getAttribute('data-calc-field') === name || [...b.childNodes].some(n => n.nodeType === 3 && n.textContent === name));
  const popBtn = (item) => { const pops = [...document.querySelectorAll('.popover')]; const pop = pops[pops.length - 1]; return pop ? [...pop.querySelectorAll('button')].find(e => e.textContent === item) : null; };
  const pickOn = async (chip, item) => { if (!chip) return false; chip.click(); await sleep(280); const t = popBtn(item); if (!t) return false; t.click(); await sleep(280); return true; };
  const setSelect = (el, value) => { if (!el) return false; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('change', { bubbles: true })); return true; };
  const setInput = (el, value) => { if (!el) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); return true; };
  // 应用：点「应用」后面板关闭=成功；否则抓 toast（失败原因）
  const applyPanel = async () => {
    const p = panel(); if (!p) return { applied: false, toast: 'no-panel' };
    const btn = [...p.querySelectorAll('.pivot-panel-actions button')].find(b => b.textContent === '应用');
    const disabled = !!btn?.disabled;
    let toast = '';
    btn?.click();
    for (let i = 0; i < 60; i++) {
      await sleep(100);
      if (!panel()) { toast = toasts().find(x => x.includes('已更新透视表')) ?? ''; break; }
      const t = toasts().find(x => !x.includes('检测到') && x !== '');
      if (t && i > 2) { toast = t; break; }
    }
    return { applied: !panel(), disabled, toast };
  };
  const zoneNames = (zone) => [...(panel()?.querySelectorAll('.pivot-zone') ?? [])].find(z => (z.querySelector('.pivot-zone-label')?.textContent ?? '') === zone)?.querySelectorAll('.field-chip-btn, .assign-tag');
  const zoneChips = (label) => { const z = [...(panel()?.querySelectorAll('.pivot-zone') ?? [])].find(z => (z.querySelector('.pivot-zone-label')?.textContent ?? '') === label); return [...(z?.querySelectorAll('.assign-tag') ?? [])].map(t => t.textContent); };
  const zoneTag = (label, name) => { const z = [...(panel()?.querySelectorAll('.pivot-zone') ?? [])].find(z => (z.querySelector('.pivot-zone-label')?.textContent ?? '') === label); return [...(z?.querySelectorAll('.assign-tag') ?? [])].find(t => t.textContent.startsWith(name)); };
  const previewText = () => panel()?.querySelector('.pivot-live-preview')?.textContent ?? '';
  // 保存：拦 createObjectURL 抓下载字节（base64 回传）
  const saveB64 = async () => {
    try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
    let captured = null;
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
    const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
    saveBtn?.click();
    await sleep(700);
    const dialogs = [];
    const seen = new Set(toasts());
    // 变更观察：toast 之间会互相顶掉（「定义未写入」只闪一下就被「已下载」顶掉），逐次变更采样
    const seenLive = [];
    const mo = new MutationObserver(() => { for (const t of toasts()) if (seenLive[seenLive.length - 1] !== t) seenLive.push(t); seenLive.forEach(t => seen.add(t)); });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    for (let i = 0; i < 5 && !captured; i++) {
      toasts().forEach(t => seen.add(t));
      const mask = document.querySelector('.modal-mask');
      if (mask) {
        dialogs.push((mask.textContent ?? '').slice(0, 240));
        const btns = [...(mask.querySelectorAll('.modal-actions button') ?? [])];
        const btn = mask.querySelector('.modal-actions button.primary') || btns.find(b => /继续|确定|保存|确认|剔除|仍要/.test(b.textContent)) || btns[btns.length - 1];
        btn?.click();
      }
      for (let j = 0; j < 20 && !captured; j++) { toasts().forEach(t => seen.add(t)); await sleep(150); }
    }
    for (let j = 0; j < 4; j++) { toasts().forEach(t => seen.add(t)); await sleep(150); }
    mo.disconnect();
    URL.createObjectURL = orig;
    if (!captured) return { bytes: null, dialogs, toasts: [...seen], seenLive };
    const ab = await captured.arrayBuffer();
    const u8 = new Uint8Array(ab);
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return { bytes: btoa(s), dialogs, toasts: [...seen], seenLive };
  };
  const undo = async () => { try { await S.api.undo(); } catch (e) {} await sleep(450); };
  const redo = async () => { try { await S.api.redo(); } catch (e) {} await sleep(450); };
  const freshDoc = async (name) => {
    const snap0 = await S.getSnapshot();
    const { __pivotDefs: _d0, __pivotUnitId: _u0, __pivots: _p0, __pivotRaw: _r0, __pivotEdited: _e0, ...snap } = snap0;
    await S.loadSnapshot({ ...snap, id: 'pvacc-' + Date.now() + '-' + Math.floor(Math.random() * 1e6) }, name, null);
    await sleep(700);
    return wb().getActiveSheet();
  };
  const fillData = async (ws, startRow = 0) => {
    ws.getRange(startRow, 0, 1, 6).setValues([__HEADER__]);
    ws.getRange(startRow + 1, 0, __DATA__.length, 6).setValues(__DATA__);
    ws.getRange(startRow + 1, 5, __DATA__.length, 1).setNumberFormat('yyyy-mm-dd');
    await sleep(400);
    return 'A' + (startRow + 1) + ':F' + (startRow + 1 + __DATA__.length);
  };
  const out = (o) => JSON.parse(JSON.stringify(o));
"""

JS_DATA = "const __HEADER__ = %s; const __DATA__ = %s;" % (HEADER_JS, DATA_JS)


class Rig:
    def __init__(self, url=URL, width=1440, height=900):
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        self.port = s.getsockname()[1]
        s.close()
        self.profile = tempfile.mkdtemp(prefix="sheetpi-pvacc-")
        self.chrome = subprocess.Popen([
            CHROME, "--headless=new", "--no-sandbox", "--disable-gpu", "--mute-audio",
            f"--window-size={width},{height}", f"--remote-debugging-port={self.port}",
            "--no-first-run", "--remote-allow-origins=*", f"--user-data-dir={self.profile}", "about:blank",
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        info = None
        for _ in range(40):
            time.sleep(0.5)
            try:
                info = json.load(urllib.request.urlopen(f"http://127.0.0.1:{self.port}/json"))
                break
            except Exception:
                pass
        if not info:
            raise RuntimeError("Chrome 调试端口未就绪")
        ws_url = next(t["webSocketDebuggerUrl"] for t in info if t["type"] == "page")
        self.ws = create_connection(ws_url, timeout=120)
        self.mid = 0
        self.send("Page.enable")
        self.send("Page.navigate", {"url": url})
        for _ in range(60):
            time.sleep(0.5)
            try:
                if self.ev("typeof window.__SHEETPI__ === 'object' && !!window.__SHEETPI__.api && !!window.__SHEETPI__.xlsxToSnapshot && !!window.__SHEETPI__.JSZip && !!window.__SHEETPI__.checkPivotPackage", raw=True):
                    break
            except Exception:
                pass
        else:
            raise RuntimeError("页面未就绪")
        time.sleep(1.0)

    def send(self, method, params=None):
        self.mid += 1
        self.ws.send(json.dumps({"id": self.mid, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == self.mid:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg["result"]

    def ev(self, expr, raw=False):
        r = self.send("Runtime.evaluate", {"expression": expr, "awaitPromise": True, "returnByValue": True})
        if r.get("exceptionDetails"):
            ed = r["exceptionDetails"]
            desc = (ed.get("exception") or {}).get("description") or ed.get("text")
            raise RuntimeError("JS 异常: " + str(desc)[:1500])
        return r["result"].get("value")

    def run(self, body):
        """在页面里跑一段 async JS（自动带公共前导：S/sleep/D/gridOf/… 与自造数据）"""
        return self.ev("(async () => {\n" + JS_DATA + "\n" + JS_COMMON + "\n" + body + "\n})()")

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass
        self.chrome.terminate()
        try:
            self.chrome.wait(timeout=5)
        except Exception:
            self.chrome.kill()

    def load_file(self, path, name):
        """把一份 xlsx 灌进新文档（fetch test-assets 相对路径，或 data: URL）"""
        with open(path, "rb") as f:
            b64 = base64.b64encode(f.read()).decode()
        return self.run(
            "const bin = atob(%s); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);"
            "const snapX = await S.xlsxToSnapshot(u8.buffer); await S.loadSnapshot(snapX, %s, null); await sleep(1500); return out({ sheets: wb().getSheets().map(s => s.getSheetName()) });"
            % (json.dumps(b64), json.dumps(name))
        )


def save_bytes(path_prefix, b64):
    data = base64.b64decode(b64)
    path = path_prefix if path_prefix.endswith(".xlsx") else path_prefix + ".xlsx"
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)
    return path, len(data)
