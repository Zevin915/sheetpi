#!/usr/bin/env python3
"""探索：页面结构 / 单元格坐标 / 输入路径。"""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "probes"))
from harness import probe, PROBES, run, js  # noqa: E402


@probe("X01_dom_layout")
def _():
    return r"""
const sh = await load({ 0: { 0: C('旧值'), 1: C('B1') }, 1: { 0: C('A2') } }, 'Layout');
const rects = {};
for (const sel of ['.univer-container', '.univer-container canvas', '.univer-render-canvas', '.doc-tabs', '.formatbar', '.footer-sum']) {
  const el = document.querySelector(sel);
  if (el) { const r = el.getBoundingClientRect(); rects[sel] = { left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; }
}
const canvases = [...document.querySelectorAll('.univer-container canvas')].map(c => ({ cls: c.className, w: c.width, h: c.height, rect: (() => { const r = c.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; })() }));
return { rects, canvases, addr: document.querySelector('.fb-addr')?.textContent, classes: [...document.querySelectorAll('.univer-container > *')].map(e => e.className).slice(0, 20) };
"""


@probe("X02_click_and_type")
def _(send, ev):
    ev(js(r"""
const sh = await load({ 0: { 0: C('旧值'), 1: C('B1') }, 1: { 0: C('A2') } }, 'ClickType');
sh.setActiveRange(sh.getRange(1, 0, 1, 1));
await sleep(500);
return true;
"""))
    rect = ev("(() => { const r = document.querySelector('.univer-container').getBoundingClientRect(); return { left: r.left, top: r.top, w: r.width, h: r.height }; })()")
    x = rect["left"] + 46 + 44
    y = rect["top"] + 24 + 12
    send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1})
    send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1})
    import time
    time.sleep(0.8)
    addr_after_click = ev("document.querySelector('.fb-addr')?.textContent")
    for ch in "abc":
        send("Input.dispatchKeyEvent", {"type": "keyDown", "text": ch, "unmodifiedText": ch, "key": ch, "code": "Key" + ch.upper(), "windowsVirtualKeyCode": ord(ch.upper())})
        send("Input.dispatchKeyEvent", {"type": "keyUp", "key": ch, "code": "Key" + ch.upper(), "windowsVirtualKeyCode": ord(ch.upper())})
        time.sleep(0.1)
    time.sleep(0.4)
    send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13})
    send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13})
    time.sleep(0.8)
    out = ev("(() => { const S = window.__SHEETX__; const sh = S.api.getActiveWorkbook().getActiveSheet(); const d = S.docs(); return { addr: document.querySelector('.fb-addr')?.textContent, A1: sh.getRange('A1').getValue(), A2: sh.getRange('A2').getValue(), dirty: d[d.length-1].dirty, status: document.querySelector('.status')?.textContent, docTitle: document.title }; })()")
    out["addrAfterClick"] = addr_after_click
    out["gridRect"] = rect
    return out


if __name__ == "__main__":
    run(PROBES)
