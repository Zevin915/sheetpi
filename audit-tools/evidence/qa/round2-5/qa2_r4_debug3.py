#!/usr/bin/env python3
"""A10 逐字复刻 + 诊断：刷新 → 命令写 → 关闭（确认）→ 重开，到底哪个环节页面没回来。
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_r4_debug3.py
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
const refR = (name) => ({ name: name + '.xlsx', stamp: { mtime: 1700000000000, size: 7000 } });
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


@probe("D3_a10_exact")
def _(send, ev):
    pre = ev(js(H + r"""
await clearPageDb(); await closeAll();
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'DbgA10b'), 'DbgA10b.xlsx', refR('DbgA10b')); await sleep(1200);
await page('A10 页面'); await sleep(3300);
return { identities: await identityRows() };
"""))
    reload_wait(send, ev)
    act = ev(js(H + r"""
const out = {};
out.docsAtStart = S.docs().map(d => ({ name: d.name, key: d.key, dirty: d.dirty }));
const r = await S.runCommand('range.write', { startRow: 2, startCol: 1, values: [['cmd-after-refresh']] });
await sleep(1000);
out.commandOk = !!r?.ok;
// 逐字复刻 closeByName
const d = S.docs().find(x => x.name === 'DbgA10b.xlsx');
out.foundDoc = !!d;
window.__confirms = 0; window.__msgs = [];
window.confirm = (m) => { window.__confirms++; window.__msgs.push(String(m).slice(0, 60)); return false; };
await S.closeDoc(d.key);
out.stillOpen = S.docs().some(x => x.key === d.key);
window.confirm = () => false;
out.afterCancel = { confirms: window.__confirms, msgs: window.__msgs, docs: S.docs().map(x => ({ name: x.name, key: x.key })),
  identities: await identityRows(), pages: S.pages().map(p => p.title) };
// 逐字复刻 forceCloseByName
if (out.stillOpen) {
  const d2 = S.docs().find(x => x.name === 'DbgA10b.xlsx');
  const oc = window.confirm; window.confirm = () => true;
  try { await S.closeDoc(d2.key); } catch (e) {} finally { window.confirm = oc; }
  await sleep(400);
}
out.afterForceClose = { docs: S.docs().map(x => ({ name: x.name, key: x.key })), identities: await identityRows() };
// 逐字复刻 reopen（等待 2500ms）
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'DbgA10b'), 'DbgA10b.xlsx', refR('DbgA10b'));
await sleep(2500);
out.afterReopen = { docs: S.docs().map(x => ({ name: x.name, key: x.key, dirty: x.dirty })), pages: S.pages().map(p => p.title),
  identities: await identityRows() };
const rows = await identityRows();
out.direct = [];
for (const rr of rows) out.direct.push({ identity: rr.identity, loaded: (await pageStore.loadPagesForIdentity(rr.identity)).map(p => p.title) });
return out;
"""))
    return {"pre": pre, "act": act}


if __name__ == "__main__":
    run(PROBES)
