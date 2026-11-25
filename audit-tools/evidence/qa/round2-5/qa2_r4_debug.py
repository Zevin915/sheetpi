#!/usr/bin/env python3
"""R4A3 追查：页面 → 建图表 → 刷新 → 关闭 → 重开，页面为什么没找到。
对照 A1（页面 → 改单元格 → 刷新 → 关闭 → 重开）是能找回的。
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_r4_debug.py
"""
import json
import sys
import time

sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js  # noqa: E402

HELPERS = r"""
const files = await import('/src/files.ts');
const pageStore = await import('/src/pageStore.ts');
const clearPageDb = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetx-pages', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    q.onupgradeneeded = () => { const d = q.result; if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages', { keyPath: 'doc' }); if (!d.objectStoreNames.contains('pagesByIdentity')) d.createObjectStore('pagesByIdentity', { keyPath: 'identity' }); }; });
  await new Promise((res, rej) => { const tx = db.transaction(['pages', 'pagesByIdentity'], 'readwrite'); tx.objectStore('pages').clear(); tx.objectStore('pagesByIdentity').clear(); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
  db.close();
};
const closeAll = async () => { const oc = window.confirm; window.confirm = () => true; try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = () => false; } await sleep(300); };
const identityRows = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetx-pages', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  try { return await new Promise((res, rej) => { const q = db.transaction('pagesByIdentity', 'readonly').objectStore('pagesByIdentity').getAll();
    q.onsuccess = () => res(q.result.map(r => ({ identity: r.identity, titles: (r.pages ?? []).map(p => p.title) }))); q.onerror = () => rej(q.error); }); }
  finally { db.close(); }
};
const keyRows = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetx-pages', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  try { return await new Promise((res, rej) => { const q = db.transaction('pages', 'readonly').objectStore('pages').getAll();
    q.onsuccess = () => res(q.result.map(r => ({ doc: r.doc, titles: (r.pages ?? []).map(p => p.title) }))); q.onerror = () => rej(q.error); }); }
  finally { db.close(); }
};
const ref = (name) => ({ name: name + '.xlsx', stamp: { mtime: 1700000000000, size: 7000 } });
const loadDoc = async (name, cells) => { await S.loadSnapshot(mk(cells, name), name + '.xlsx', ref(name)); await sleep(1200); return S.docs().slice(-1)[0].key; };
const page = (t) => S.runTask('page-create', { title: t, html: '<!doctype html><html><body>' + t + '</body></html>' });
"""


@probe("D_chart_page_loss")
def _(send, ev):
    # 1) 建页面之前/之后/建图之后的页面存储
    pre = ev(js(HELPERS + r"""
await clearPageDb(); await closeAll();
const data = { 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) } };
await loadDoc('DbgChart', data);
const key = S.docs().slice(-1)[0].key;
const sh = api.getActiveWorkbook().getActiveSheet(); sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(300);
await page('调试图表页面'); await sleep(1300);
const afterPage = { key, identities: await identityRows(), keys: await keyRows() };
await S.runTask('chart-create', { range: 'A1:B3', kind: 'bar', title: '图表' }); await sleep(1000);
const afterChart = { identities: await identityRows(), keys: await keyRows() };
await sleep(3200);
const sess = await files.loadSession();
return { key, afterPage, afterChart,
  session: (sess?.docs ?? []).map(d => ({ name: d.name, dirty: !!d.dirty, pagesOnly: !!d.pagesOnly,
    pages: (d.snapshot?.__pages ?? []).map(p => p.title),
    sheets: Object.values(d.snapshot?.sheets ?? {}).map(s => ({ name: s.name, rows: s.rowCount, cols: s.columnCount })),
    firstCells: (() => { const out = []; const cd = Object.values(d.snapshot?.sheets ?? {})[0]?.cellData ?? {}; for (const r of Object.keys(cd).slice(0, 4)) for (const c of Object.keys(cd[r] ?? {}).slice(0, 4)) out.push([Number(r), Number(c), cd[r][c]?.v, cd[r][c]?.t]); return out; })() })) };
"""))
    # 2) 刷新
    send("Page.reload", {"ignoreCache": False})
    deadline = time.time() + 40
    ready = False
    while time.time() < deadline:
        time.sleep(0.6)
        try:
            if ev("!!(window.__SHEETX__ && window.__SHEETX__.api)"):
                ready = True; break
        except Exception:
            pass
    if not ready:
        return {"pre": pre, "error": "刷新后未就绪"}
    last = None
    for _ in range(20):
        time.sleep(0.6)
        try:
            cur = ev("JSON.stringify(window.__SHEETX__.docs().map(d => d.name))")
            cur = json.loads(cur) if isinstance(cur, str) else cur
        except Exception:
            continue
        if cur == last and cur: break
        last = cur
    time.sleep(1.2)
    post = ev(js(HELPERS + r"""
const restored = { keys: await keyRows(), identities: await identityRows(),
  docs: S.docs().map(d => ({ name: d.name, dirty: d.dirty })), pages: S.pages().map(p => p.title) };
// 直接按身份查一次页面（不经过应用）
const rows = await identityRows();
const direct = [];
for (const r of rows) direct.push({ identity: r.identity, loaded: (await pageStore.loadPagesForIdentity(r.identity)).map(p => p.title) });
return { restored, direct };
"""))
    # 3) 关闭 + 重开
    act = ev(js(HELPERS + r"""
const d = S.docs().find(x => x.name === 'DbgChart.xlsx');
window.__confirms = 0; window.confirm = () => { window.__confirms++; return false; };
await S.closeDoc(d.key);
const stillOpen = S.docs().some(x => x.key === d.key);
window.confirm = () => false;
if (stillOpen) { const oc = window.confirm; window.confirm = () => true; await S.closeDoc(d.key); window.confirm = oc; }
await sleep(500);
const afterClose = { keys: await keyRows(), identities: await identityRows() };
await S.loadSnapshot(mk({ 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) } }, 'DbgChart'), 'DbgChart.xlsx', { name: 'DbgChart.xlsx', stamp: { mtime: 1700000000000, size: 7000 } });
await sleep(2000);
const afterReopen = { pages: S.pages().map(p => p.title), keys: await keyRows(), identities: await identityRows(),
  docs: S.docs().map(d => ({ name: d.name, key: d.key, dirty: d.dirty })) };
const rows = await identityRows();
const direct = [];
for (const r of rows) direct.push({ identity: r.identity, loaded: (await pageStore.loadPagesForIdentity(r.identity)).map(p => p.title) });
return { confirms: window.__confirms, stillOpen, afterClose, afterReopen, direct };
"""))
    return {"pre": pre, "post": post, "act": act}


if __name__ == "__main__":
    run(PROBES)
