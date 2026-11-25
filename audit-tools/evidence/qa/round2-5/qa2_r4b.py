#!/usr/bin/env python3
"""第四轮追加：刷新恢复后再用命令层 / 写任务修改，关闭仍要弹确认。

- R4A10：页面 → 刷新 → S.runCommand('range.write') → 关闭（命令层只调 ctx.markDirty，靠 Univer mutation 清页面标记）
- R4A11：页面 → 刷新 → S.runTask('dedup', remove) → 关闭
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_r4b.py
"""
import json
import sys
import time

sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js  # noqa: E402

STAMP = "{ mtime: 1700000000000, size: 7000 }"

HELPERS = r"""
const files = await import('/src/files.ts');
const clearPageDb = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetx-pages', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    q.onupgradeneeded = () => { const d = q.result; if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages', { keyPath: 'doc' }); if (!d.objectStoreNames.contains('pagesByIdentity')) d.createObjectStore('pagesByIdentity', { keyPath: 'identity' }); }; });
  await new Promise((res, rej) => { const tx = db.transaction(['pages', 'pagesByIdentity'], 'readwrite'); tx.objectStore('pages').clear(); tx.objectStore('pagesByIdentity').clear(); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
  db.close();
};
const closeAll = async () => { const oc = window.confirm; window.confirm = () => true; try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = () => false; } await sleep(300); };
const ref = (name) => ({ name: name + '.xlsx', stamp: """ + STAMP + r""" });
const loadDoc = async (name, cells) => { await S.loadSnapshot(mk(cells ?? { 0: { 0: C('v') } }, name), name + '.xlsx', ref(name)); await sleep(1200); return S.docs().slice(-1)[0].key; };
const page = (t) => S.runTask('page-create', { title: t, html: '<!doctype html><html><body>' + t + '</body></html>' });
const sessionFlags = async () => { const s = await files.loadSession(); return (s?.docs ?? []).map(d => ({ name: d.name, dirty: !!d.dirty, pagesOnly: !!d.pagesOnly, pages: (d.snapshot?.__pages ?? []).map(p => p.title) })); };
"""

ACT = r"""
const files = await import('/src/files.ts');
const refR = (name) => ({ name: name + '.xlsx', stamp: """ + STAMP + r""" });
const closeByName = async (name, ret) => {
  const d = S.docs().find(x => x.name === name + '.xlsx');
  if (!d) return { found: false };
  window.__confirms = 0; window.__msgs = [];
  window.confirm = (m) => { window.__confirms++; window.__msgs.push(String(m).slice(0, 60)); return ret; };
  await S.closeDoc(d.key);
  const stillOpen = S.docs().some(x => x.key === d.key);
  window.confirm = () => false;
  return { found: true, confirms: window.__confirms, msgs: window.__msgs, stillOpen, closed: !stillOpen };
};
const forceCloseByName = async (name) => { const d = S.docs().find(x => x.name === name + '.xlsx'); if (!d) return; const oc = window.confirm; window.confirm = () => true; try { await S.closeDoc(d.key); } catch (e) {} finally { window.confirm = oc; } await sleep(400); };
const reopen = async (name, cells) => { await S.loadSnapshot(mk(cells, name), name + '.xlsx', refR(name)); await sleep(2500); return S.pages().map(p => p.title); };
"""


def reload_wait(send, ev):
    send("Page.reload", {"ignoreCache": False})
    deadline = time.time() + 40
    ready = False
    while time.time() < deadline:
        time.sleep(0.6)
        try:
            if ev("!!(window.__SHEETX__ && window.__SHEETX__.api && typeof window.__SHEETX__.runTask === 'function')"):
                ready = True; break
        except Exception:
            pass
    if not ready:
        raise RuntimeError("刷新后未就绪")
    last = None
    for _ in range(20):
        time.sleep(0.6)
        try:
            cur = ev("JSON.stringify(window.__SHEETX__.docs().map(d => d.name))")
            cur = json.loads(cur) if isinstance(cur, str) else cur
        except Exception:
            continue
        if cur and cur == last:
            break
        last = cur
    time.sleep(1.0)


@probe("R4A10_refresh_then_command_write")
def _(send, ev):
    pre = ev(js(HELPERS + r"""
await clearPageDb(); await closeAll();
await loadDoc('R4A10');
await page('A10 页面'); await sleep(3300);
return { flags: await sessionFlags() };
"""))
    reload_wait(send, ev)
    act = ev(js(ACT + r"""
const r = await S.runCommand('range.write', { startRow: 2, startCol: 1, values: [['cmd-after-refresh']] });
await sleep(1000);
const c = await closeByName('R4A10', false);
if (c.stillOpen) await forceCloseByName('R4A10');
const pages = await reopen('R4A10', { 0: { 0: C('v') } });
return { commandOk: !!r?.ok, close: c, pagesAfterReopen: pages };
"""))
    return {"beforeRefresh": pre, "after": act}


@probe("R4A11_refresh_then_dedup")
def _(sender, ev):
    pre = ev(js(HELPERS + r"""
await clearPageDb(); await closeAll();
const data = { 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('a'), 1: C(1) }, 2: { 0: C('a'), 1: C(1) }, 3: { 0: C('b'), 1: C(2) } };
await loadDoc('R4A11', data);
await page('A11 页面'); await sleep(3300);
return { flags: await sessionFlags() };
"""))
    sender("Page.reload", {"ignoreCache": False})
    deadline = time.time() + 40
    ready = False
    while time.time() < deadline:
        time.sleep(0.6)
        try:
            if ev("!!(window.__SHEETX__ && window.__SHEETX__.api && typeof window.__SHEETX__.runTask === 'function')"):
                ready = True; break
        except Exception:
            pass
    if not ready:
        return {"beforeRefresh": pre, "error": "刷新后未就绪"}
    last = None
    for _ in range(20):
        time.sleep(0.6)
        try:
            cur = ev("JSON.stringify(window.__SHEETX__.docs().map(d => d.name))")
            cur = json.loads(cur) if isinstance(cur, str) else cur
        except Exception:
            continue
        if cur and cur == last:
            break
        last = cur
    time.sleep(1.0)
    act = ev(js(ACT + r"""
const r = await S.runTask('dedup', { range: 'A1:B4', remove: true });
await sleep(1200);
const c = await closeByName('R4A11', false);
if (c.stillOpen) await forceCloseByName('R4A11');
const data = { 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('a'), 1: C(1) }, 2: { 0: C('a'), 1: C(1) }, 3: { 0: C('b'), 1: C(2) } };
const pages = await reopen('R4A11', data);
return { ok: r ? JSON.stringify(r).slice(0, 120) : null, close: c, pagesAfterReopen: pages };
"""))
    return {"beforeRefresh": pre, "after": act}


if __name__ == "__main__":
    run(PROBES)
