#!/usr/bin/env python3
"""第五轮追加（C 项问题）：刚建完第二张页面就刷新，恢复点是否可能落后于 pageStore，
导致关闭时用快照里的旧 __pages 把新页面从 IndexedDB 覆盖掉。

步骤：页面一 → 等恢复点写入 → 建页面二 → 立刻刷新（不等待）→ 刷新后关闭 → 重开看两张页面。
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_r5b.py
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
const closeAll = async () => { const oc = window.confirm; window.confirm = () => true; try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = () => false; } await sleep(300); };
const ref = (name) => ({ name: name + '.xlsx', stamp: { mtime: 1700000000000, size: 7000 } });
const loadDoc = async (name) => { await S.loadSnapshot(mk({ 0: { 0: C('v') } }, name), name + '.xlsx', ref(name)); await sleep(1200); };
const page = (t) => S.runTask('page-create', { title: t, html: '<!doctype html><html><body>' + t + '</body></html>' });
const sessionFlags = async () => { const s = await files.loadSession(); return (s?.docs ?? []).map(d => ({ name: d.name, dirty: !!d.dirty, pagesOnly: !!d.pagesOnly, pages: (d.snapshot?.__pages ?? []).map(p => p.title) })); };
const identityRows = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetx-pages', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  try { return await new Promise((res, rej) => { const q = db.transaction('pagesByIdentity', 'readonly').objectStore('pagesByIdentity').getAll();
    q.onsuccess = () => res(q.result.map(r => ({ identity: r.identity, titles: (r.pages ?? []).map(p => p.title) }))); q.onerror = () => rej(q.error); }); }
  finally { db.close(); }
};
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


@probe("R5B8_page_create_then_immediate_refresh")
def _(send, ev):
    pre = ev(js(H + r"""
await clearPageDb(); await closeAll();
await loadDoc('R5B8');
await page('B8 页面一'); await sleep(3300);
return { flags: await sessionFlags(), identities: (await identityRows()).map(r => r.titles) };
"""))
    # 建第二张后立刻刷新：不给 savePagesNow 里的 persistSession 留时间
    ev(js(H + r"""
await page('B8 页面二');
return { identitiesRightAfter: (await identityRows()).map(r => r.titles) };
"""))
    reload_wait(send, ev)
    post = ev(js(H + r"""
const flags = await sessionFlags();
const target = S.docs().find(d => d.name === 'R5B8.xlsx');
const key = target?.key;
const pageListInSnapshot = (target?.snapshot?.__pages ?? []).map(p => p.title);
return { flags, pagesInRestoredSnapshot: pageListInSnapshot, identitiesBeforeClose: (await identityRows()).map(r => r.titles) };
"""))
    act = ev(js(H + r"""
const d = S.docs().find(x => x.name === 'R5B8.xlsx');
window.__confirms = 0; window.confirm = () => { window.__confirms++; return true; };
await S.closeDoc(d.key);
const stillOpen = S.docs().some(x => x.key === d.key);
window.confirm = () => false;
const identitiesAfterClose = (await identityRows()).map(r => r.titles);
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'R5B8'), 'R5B8.xlsx', { name: 'R5B8.xlsx', stamp: { mtime: 1700000000000, size: 7000 } });
await sleep(2500);
return { confirms: window.__confirms, stillOpen, identitiesAfterClose, pagesAfterReopen: S.pages().map(p => p.title) };
"""))
    return {"beforeRefresh": pre, "afterRefresh": post, "afterClose": act}


if __name__ == "__main__":
    run(PROBES)
