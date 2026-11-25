#!/usr/bin/env python3
"""QA2 追加：页面-only 改动 + 标签被 LRU 释放（快照置空）后关闭，是否还会误弹确认。

复现步骤：
  1) 打开一个拖入式文件（ref 只有 name+stamp，没有 path/handle），新建一个页面；
  2) 再打开 6 个文件，把它的快照挤出内存（evicted=true）；
  3) 关闭这个后台标签：页面已经落盘且能按文件身份找回，本应跳过确认。
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_pages3.py
"""
import sys

sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run  # noqa: E402


@probe("P5J_evicted_page_only_close")
def _():
    return r"""
try {
const clearPageDb = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetx-pages', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    q.onupgradeneeded = () => { const d = q.result; if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages', { keyPath: 'doc' }); if (!d.objectStoreNames.contains('pagesByIdentity')) d.createObjectStore('pagesByIdentity', { keyPath: 'identity' }); }; });
  await new Promise((res, rej) => { const tx = db.transaction(['pages', 'pagesByIdentity'], 'readwrite'); tx.objectStore('pages').clear(); tx.objectStore('pagesByIdentity').clear(); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
  db.close();
};
const closeAll = async () => { const oc = window.confirm; window.confirm = () => true; try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = oc; } await sleep(400); };
await clearPageDb(); await closeAll();
const ref = { name: 'EvictMe.xlsx', stamp: { mtime: 1700000000000, size: 7000 } };
const snap = mk({ 0: { 0: C('evict') } }, 'EvictMe');
await S.loadSnapshot(snap, 'EvictMe.xlsx', { name: ref.name, stamp: { ...ref.stamp } }); await sleep(1200);
const key = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '被释放前的页面', html: '<!doctype html><html><body>x</body></html>' });
await sleep(1400);
for (let i = 0; i < 6; i++) {
  await S.loadSnapshot(mk({ 0: { 0: C('other' + i) } }, 'Other' + i), 'Other' + i + '.xlsx', null);
  await sleep(700);
}
await sleep(800);
const evictedDoc = S.docs().find(d => d.key === key);
let confirms = 0; const msgs = []; const oc2 = window.confirm;
window.confirm = (m) => { confirms++; msgs.push(String(m).slice(0, 80)); return false; };
await S.closeDoc(key);
window.confirm = oc2;
const stillOpen = S.docs().some(d => d.key === key);
// 强制关闭后按同一文件身份重开：页面应该能找回
if (stillOpen) {
  const oc3 = window.confirm; window.confirm = () => true; await S.closeDoc(key); window.confirm = oc3;
  await sleep(400);
}
await S.loadSnapshot(mk({ 0: { 0: C('evict') } }, 'EvictMe'), 'EvictMe.xlsx', { name: ref.name, stamp: { ...ref.stamp } });
await sleep(1400);
const pagesAfterReopen = S.pages().map(p => p.title);
return { evicted: !!evictedDoc?.evicted, snapshotLoaded: !!evictedDoc?.loaded, confirms, msgs, stillOpen, pagesAfterReopen };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


if __name__ == "__main__":
    run(PROBES)
