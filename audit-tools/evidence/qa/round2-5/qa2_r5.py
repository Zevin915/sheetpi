#!/usr/bin/env python3
"""QA 第五轮：复核 closeDoc“只改了页面”分支在快照被 LRU 回收后的处理。

A 方向（该弹必须弹，页面不丢）：
  R5A1 建页面 → 改单元格 → 切走 → 回收 → 关闭
  R5A2 刷新恢复 → 切到它 → 改单元格 → 切走 → 回收 → 关闭
  R5A3 建页面 → 建图表 / 动画 → 切走 → 回收 → 关闭
B 方向（页面不丢 / 不误弹）：
  R5B4 建两张页面 → 切走 → 回收 → 关闭
  R5B4b 建两张页面 → 刷新 → 回收（从未打开）→ 关闭（走 ensureDocLoaded 取回快照）
  R5B5 刷新 → 切到它 → 再建一张页面 → 切走 → 回收 → 关闭
  R5B6 刷新 → 回收 → 关闭 → 再刷新一次 → 标签不在、页面还能找回
  R5B7 刷新 → 回收 → 清掉快照缓存 → 关闭（应弹确认、不能把页面写空）
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_r5.py
"""
import json
import sys
import time

sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js  # noqa: E402

H = r"""
const files = await import('/src/files.ts');
const pageStore = await import('/src/pageStore.ts');
const clearPageDb = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetx-pages', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    q.onupgradeneeded = () => { const d = q.result; if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages', { keyPath: 'doc' }); if (!d.objectStoreNames.contains('pagesByIdentity')) d.createObjectStore('pagesByIdentity', { keyPath: 'identity' }); }; });
  await new Promise((res, rej) => { const tx = db.transaction(['pages', 'pagesByIdentity'], 'readwrite'); tx.objectStore('pages').clear(); tx.objectStore('pagesByIdentity').clear(); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
  db.close();
};
const identityRows = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetx-pages', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  try { return await new Promise((res, rej) => { const q = db.transaction('pagesByIdentity', 'readonly').objectStore('pagesByIdentity').getAll();
    q.onsuccess = () => res(q.result.map(r => ({ identity: r.identity, titles: (r.pages ?? []).map(p => p.title) }))); q.onerror = () => rej(q.error); }); }
  finally { db.close(); }
};
const closeAll = async () => { const oc = window.confirm; window.confirm = () => true; try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = () => false; } await sleep(300); };
const ref = (name) => ({ name: name + '.xlsx', stamp: { mtime: 1700000000000, size: 7000 } });
const loadDoc = async (name, cells) => { await S.loadSnapshot(mk(cells ?? { 0: { 0: C('v') } }, name), name + '.xlsx', ref(name)); await sleep(1200); return S.docs().slice(-1)[0].key; };
const page = (t) => S.runTask('page-create', { title: t, html: '<!doctype html><html><body>' + t + '</body></html>' });
const evict = async (name) => {
  for (let i = 0; i < 7; i++) { await S.loadSnapshot(mk({ 0: { 0: C('o' + i) } }, 'R5Ev' + i), 'R5Ev' + i + '.xlsx', null); await sleep(550); }
  await sleep(800);
  return !!S.docs().find(d => d.name === name + '.xlsx')?.evicted;
};
const closeByName = async (name, ret) => {
  const d = S.docs().find(x => x.name === name + '.xlsx');
  if (!d) return { found: false };
  window.__confirms = 0; window.__msgs = [];
  window.confirm = (m) => { window.__confirms++; window.__msgs.push(String(m).slice(0, 80)); return ret; };
  await S.closeDoc(d.key);
  const stillOpen = S.docs().some(x => x.key === d.key);
  window.confirm = () => false;
  return { found: true, confirms: window.__confirms, msgs: window.__msgs, stillOpen, closed: !stillOpen };
};
const forceCloseByName = async (name) => { const d = S.docs().find(x => x.name === name + '.xlsx'); if (!d) return; const oc = window.confirm; window.confirm = () => true; try { await S.closeDoc(d.key); } catch (e) {} finally { window.confirm = oc; } await sleep(400); };
const reopen = async (name, cells) => { await S.loadSnapshot(mk(cells ?? { 0: { 0: C('v') } }, name), name + '.xlsx', ref(name)); await sleep(2500); return S.pages().map(p => p.title); };
const switchTo = async (name) => { const d = S.docs().find(x => x.name === name + '.xlsx'); if (!d) return { found: false }; await S.switchDoc(d.key); await sleep(1300); return { found: true, pages: S.pages().map(p => p.title) }; };
const sessionFlags = async () => { const s = await files.loadSession(); return (s?.docs ?? []).map(d => ({ name: d.name, dirty: !!d.dirty, pagesOnly: !!d.pagesOnly, pages: (d.snapshot?.__pages ?? []).map(p => p.title) })); };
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


@probe("R5A1_page_cell_evict_close")
def _():
    return H + r"""
try {
await clearPageDb(); await closeAll();
await loadDoc('R5A1');
await page('A1 页面'); await sleep(900);
api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('cell-edit'); await sleep(800);
await loadDoc('R5A1_Other');
const ev = await evict('R5A1');
const c = await closeByName('R5A1', false);
if (c.stillOpen) await forceCloseByName('R5A1');
const pages = await reopen('R5A1');
return { evicted: ev, close: c, pagesAfterReopen: pages };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("R5A2_refresh_cell_evict_close")
def _(send, ev):
    pre = ev(js(H + r"""
await clearPageDb(); await closeAll();
await loadDoc('R5A2');
await page('A2 页面'); await sleep(900);
await loadDoc('R5A2_Other');
await sleep(3300);
return { flags: await sessionFlags(), active: S.docs().slice(-1)[0]?.name };
"""))
    reload_wait(send, ev)
    act = ev(js(H + r"""
const sw = await switchTo('R5A2');
api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('cell-after-refresh'); await sleep(900);
await switchTo('R5A2_Other');
const ev = await evict('R5A2');
const c = await closeByName('R5A2', false);
if (c.stillOpen) await forceCloseByName('R5A2');
const pages = await reopen('R5A2');
return { switched: sw, evicted: ev, close: c, pagesAfterReopen: pages };
"""))
    return {"beforeRefresh": pre, "after": act}


@probe("R5A3_chart_or_anim_evict_close")
def _():
    return H + r"""
try {
const out = {};
await clearPageDb(); await closeAll();
const data = { 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) } };
await loadDoc('R5A3C', data);
const sh = api.getActiveWorkbook().getActiveSheet(); sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(300);
await page('A3 图表页面'); await sleep(800);
await S.runTask('chart-create', { range: 'A1:B3', kind: 'bar', title: '图表' }); await sleep(900);
await loadDoc('R5A3C_Other');
let ev = await evict('R5A3C');
let c = await closeByName('R5A3C', false);
if (c.stillOpen) await forceCloseByName('R5A3C');
out.chart = { evicted: ev, close: c, pagesAfterReopen: await reopen('R5A3C', data) };
// 动画
await clearPageDb(); await closeAll();
await loadDoc('R5A3A');
await page('A3 动画页面'); await sleep(800);
await S.runTask('animate-create', { kind: 'sine', title: '动画' }); await sleep(900);
await loadDoc('R5A3A_Other');
ev = await evict('R5A3A');
c = await closeByName('R5A3A', false);
if (c.stillOpen) await forceCloseByName('R5A3A');
out.anim = { evicted: ev, close: c, pagesAfterReopen: await reopen('R5A3A') };
return out;
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("R5B4_two_pages_evict_close")
def _():
    return H + r"""
try {
await clearPageDb(); await closeAll();
await loadDoc('R5B4');
await page('B4 页面一'); await sleep(700);
await page('B4 页面二'); await sleep(1000);
await loadDoc('R5B4_Other');
const ev = await evict('R5B4');
const c = await closeByName('R5B4', false);
const pages = await reopen('R5B4');
return { evicted: ev, close: c, pagesAfterReopen: pages, identities: (await identityRows()).map(r => r.titles) };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("R5B4b_two_pages_refresh_evict_close")
def _(send, ev):
    pre = ev(js(H + r"""
await clearPageDb(); await closeAll();
await loadDoc('R5B4b');
await page('B4b 页面一'); await sleep(700);
await page('B4b 页面二'); await sleep(900);
await loadDoc('R5B4b_Other');
await sleep(3300);
return { flags: await sessionFlags() };
"""))
    reload_wait(send, ev)
    act = ev(js(H + r"""
const evicted = await evict('R5B4b');   // 刷新后从未打开过，走 ensureDocLoaded 取回快照
const c = await closeByName('R5B4b', false);
const pages = await reopen('R5B4b');
return { evicted, close: c, pagesAfterReopen: pages, identities: (await identityRows()).map(r => r.titles) };
"""))
    return {"beforeRefresh": pre, "after": act}


@probe("R5B5_refresh_new_page_evict_close")
def _(send, ev):
    pre = ev(js(H + r"""
await clearPageDb(); await closeAll();
await loadDoc('R5B5');
await page('B5 页面一'); await sleep(900);
await loadDoc('R5B5_Other');
await sleep(3300);
return { flags: await sessionFlags() };
"""))
    reload_wait(send, ev)
    act = ev(js(H + r"""
const sw = await switchTo('R5B5');
await page('B5 页面二'); await sleep(1000);
await switchTo('R5B5_Other');
const evicted = await evict('R5B5');
const c = await closeByName('R5B5', false);
const pages = await reopen('R5B5');
return { switched: sw, evicted, close: c, pagesAfterReopen: pages };
"""))
    return {"beforeRefresh": pre, "after": act}


@probe("R5B6_refresh_evict_close_refresh_again")
def _(send, ev):
    pre = ev(js(H + r"""
await clearPageDb(); await closeAll();
await loadDoc('R5B6');
await page('B6 页面'); await sleep(900);
await loadDoc('R5B6_Other');
await sleep(3300);
return { flags: await sessionFlags() };
"""))
    reload_wait(send, ev)
    step1 = ev(js(H + r"""
const evicted = await evict('R5B6');
const c = await closeByName('R5B6', false);
return { evicted, close: c, docsAfterClose: S.docs().map(d => d.name) };
"""))
    time.sleep(3.0)   # 等关标签后的恢复点重写
    reload_wait(send, ev)
    step2 = ev(js(H + r"""
const docs = S.docs().map(d => ({ name: d.name, dirty: d.dirty }));
const pages = await reopen('R5B6');
return { docsAfterSecondRefresh: docs, targetStillOpen: docs.some(d => d.name === 'R5B6.xlsx'), pagesAfterReopen: pages };
"""))
    return {"beforeRefresh": pre, "afterClose": step1, "afterSecondRefresh": step2}


@probe("R5B7_cache_missing_evict_close")
def _(send, ev):
    pre = ev(js(H + r"""
await clearPageDb(); await closeAll();
await loadDoc('R5B7');
await page('B7 页面'); await sleep(900);
await loadDoc('R5B7_Other');
await sleep(3300);
return { flags: await sessionFlags() };
"""))
    reload_wait(send, ev)
    act = ev(js(H + r"""
const target = S.docs().find(d => d.name === 'R5B7.xlsx');
const key = target?.key;
const evicted = await evict('R5B7');
const cachedBefore = key ? !!(await files.loadCachedSnapshot(key)) : null;
if (key) await files.dropCachedSnapshot(key);          // 模拟缓存被清掉
const cachedAfter = key ? !!(await files.loadCachedSnapshot(key)) : null;
const identitiesBefore = (await identityRows()).map(r => r.titles);
window.__confirms = 0; window.__msgs = []; window.__toasts = [];
window.confirm = (m) => { window.__confirms++; window.__msgs.push(String(m).slice(0, 80)); return false; };
await S.closeDoc(key);
const stillOpen = S.docs().some(d => d.key === key);
window.confirm = () => false;
// 收集提示（ensureDocLoaded 失败会 toast）
for (let i = 0; i < 10; i++) { await sleep(200); const t = document.querySelector('.toast')?.textContent ?? null; if (t && !window.__toasts.includes(t)) window.__toasts.push(t); }
const identitiesAfter = (await identityRows()).map(r => r.titles);
if (stillOpen) await forceCloseByName('R5B7');
const pages = await reopen('R5B7');
return { evicted, cachedBefore, cachedAfter, identitiesBefore,
  close: { confirms: window.__confirms, msgs: window.__msgs, stillOpen, closed: !stillOpen }, toasts: window.__toasts,
  identitiesAfter, pagesAfterReopen: pages };
"""))
    return {"beforeRefresh": pre, "after": act}


if __name__ == "__main__":
    run(PROBES)
