#!/usr/bin/env python3
"""追查 R4A10：刷新 → 命令层写单元格（会弹确认）→ 关闭 → 重开，页面为什么没找到。
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_r4_debug2.py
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
const page = (t) => S.runTask('page-create', { title: t, html: '<!doctype html><html><body>' + t + '</body></html>' });
"""


def reload_wait(send, ev):
    send("Page.reload", {"ignoreCache": False})
    deadline = time.time() + 40
    while time.time() < deadline:
        time.sleep(0.6)
        try:
            if ev("!!(window.__SHEETX__ && window.__SHEETX__.api && typeof window.__SHEETX__.runTask === 'function')"):
                break
        except Exception:
            pass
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


@probe("D2_a10")
def _(send, ev):
    pre = ev(js(H + r"""
await clearPageDb(); await closeAll();
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'DbgA10'), 'DbgA10.xlsx', ref('DbgA10')); await sleep(1200);
const key = S.docs().slice(-1)[0].key;
await page('A10 页面'); await sleep(1300);
const afterPage = { key, identities: await identityRows(), keys: await keyRows() };
await sleep(3200);
const sess = await files.loadSession();
return { key, afterPage, session: (sess?.docs ?? []).map(d => ({ name: d.name, dirty: !!d.dirty, pagesOnly: !!d.pagesOnly, pages: (d.snapshot?.__pages ?? []).map(p => p.title) })) };
"""))
    reload_wait(send, ev)
    afterRefresh = ev(js(H + r"""
const docs = S.docs().map(d => ({ name: d.name, key: d.key, dirty: d.dirty }));
const beforeCmd = { identities: await identityRows(), keys: await keyRows(), pages: S.pages().map(p => p.title) };
const r = await S.runCommand('range.write', { startRow: 2, startCol: 1, values: [['cmd-edit']] });
await sleep(1000);
const afterCmd = { identities: await identityRows(), keys: await keyRows(), valueB3: String(api.getActiveWorkbook().getActiveSheet().getRange('B3').getValue()) };
return { docs, commandOk: !!r?.ok, beforeCmd, afterCmd };
"""))
    afterClose = ev(js(H + r"""
const d = S.docs().find(x => x.name === 'DbgA10.xlsx');
window.__confirms = 0; window.confirm = () => { window.__confirms++; return false; };
await S.closeDoc(d.key);
const stillOpen = S.docs().some(x => x.key === d.key);
window.confirm = () => false;
const afterCancel = { confirms: window.__confirms, stillOpen, identities: await identityRows(), keys: await keyRows() };
if (stillOpen) { const oc = window.confirm; window.confirm = () => true; await S.closeDoc(d.key); window.confirm = oc; }
await sleep(600);
const afterClose = { identities: await identityRows(), keys: await keyRows(), docs: S.docs().map(x => x.name) };
return { afterCancel, afterClose };
"""))
    reopen = ev(js(H + r"""
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'DbgA10'), 'DbgA10.xlsx', { name: 'DbgA10.xlsx', stamp: { mtime: 1700000000000, size: 7000 } });
await sleep(2500);
const identities = await identityRows();
const direct = [];
for (const r of identities) direct.push({ identity: r.identity, loaded: (await pageStore.loadPagesForIdentity(r.identity)).map(p => p.title) });
return { pages: S.pages().map(p => p.title), keys: await keyRows(), identities, direct,
  docs: S.docs().map(d => ({ name: d.name, key: d.key, dirty: d.dirty })) };
"""))
    return {"pre": pre, "afterRefresh": afterRefresh, "afterClose": afterClose, "reopen": reopen}


if __name__ == "__main__":
    run(PROBES)
