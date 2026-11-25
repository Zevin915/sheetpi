#!/usr/bin/env python3
"""QA2 独立复核 · 修5 追加角度。

- P5H：连续两次页面操作之后关闭标签，还会不会（应该）跳过确认？
        页面已经单独落盘，理论上不该因为“只改了页面”弹确认；这里测 1 次 / 2 次 / 改名 三种情况。
- P5I：先改单元格（不保存）、切标签再切回（让内存快照带上未保存内容）、再建页面、关闭放弃并重开：
        页面身份是从“当前内存快照”算的，可能和磁盘上的文件对不上，确认页面会不会因此找不回。
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_pages2.py
"""
import sys

sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run  # noqa: E402

HELPERS = r"""
const clearPageDb = async () => {
  const db = await new Promise((res, rej) => {
    const q = indexedDB.open('sheetx-pages', 2);
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    q.onupgradeneeded = () => { const d = q.result;
      if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages', { keyPath: 'doc' });
      if (!d.objectStoreNames.contains('pagesByIdentity')) d.createObjectStore('pagesByIdentity', { keyPath: 'identity' }); };
  });
  await new Promise((res, rej) => { const tx = db.transaction(['pages', 'pagesByIdentity'], 'readwrite'); tx.objectStore('pages').clear(); tx.objectStore('pagesByIdentity').clear(); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
  db.close();
};
const closeAllDocs = async () => {
  const oc = window.confirm; window.confirm = () => true;
  try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = oc; }
  await sleep(400);
};
const stubConfirm = (ret) => { window.__confirms = 0; window.__msgs = []; window.confirm = (m) => { window.__confirms++; window.__msgs.push(String(m).slice(0, 100)); return ret; }; };
const restoreConfirm = () => { window.confirm = () => false; };
const mkState = (bytes, name) => {
  const st = { bytes: new Uint8Array(bytes), lastModified: 1700000000000, name };
  st.handle = { name, kind: 'file', isSameEntry: async () => false,
    getFile: async () => new File([st.bytes], name, { lastModified: st.lastModified }),
    createWritable: async () => { const chunks = []; return { write: async (b) => { chunks.push(new Uint8Array(b)); },
      close: async () => { const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let off = 0; for (const c of chunks) { out.set(c, off); off += c.length; } st.bytes = out; st.lastModified += 60000; } }; } };
  return st;
};
const xlsxBytes = async (cells, name) => new Uint8Array(await (await import('/src/convert.ts')).snapshotToXlsx(mk(cells, name)));
const openHandle = async (st) => {
  const files = await import('/src/files.ts');
  window.showOpenFilePicker = async () => [st.handle];
  const r = await files.openFile();
  await S.loadSnapshot(r.snapshot, r.name, r.ref); await sleep(1100);
  return r;
};
const page = (t) => S.runTask('page-create', { title: t, html: '<!doctype html><html><body>' + t + '</body></html>' }).then(r => { return r; });
const identityRows = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetx-pages', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  try { return await new Promise((res, rej) => { const q = db.transaction('pagesByIdentity', 'readonly').objectStore('pagesByIdentity').getAll();
    q.onsuccess = () => res(q.result.map(r => ({ identity: r.identity, titles: (r.pages ?? []).map(p => p.title) }))); q.onerror = () => rej(q.error); }); }
  finally { db.close(); }
};
"""


@probe("P5H_close_after_two_page_ops")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const out = {};
// A) 1 次页面操作：不应弹确认
await S.loadSnapshot(mk({ 0: { 0: C('a') } }, 'OnePage'), 'OnePage.xlsx', { name: 'OnePage.xlsx', path: '/tmp/qa2-OnePage.xlsx' });
await sleep(1000);
let key = S.docs().slice(-1)[0].key;
await page('页面一'); await sleep(1200);
stubConfirm(false); await S.closeDoc(key); out.oneOp = { confirms: window.__confirms, closed: !S.docs().some(d => d.key === key) }; restoreConfirm(); await sleep(400);
// B) 2 次页面操作（连续新建两张）：是否仍不弹确认？
await S.loadSnapshot(mk({ 0: { 0: C('b') } }, 'TwoPages'), 'TwoPages.xlsx', { name: 'TwoPages.xlsx', path: '/tmp/qa2-TwoPages.xlsx' });
await sleep(1000);
key = S.docs().slice(-1)[0].key;
await page('页面一'); await sleep(700); await page('页面二'); await sleep(1200);
stubConfirm(true); await S.closeDoc(key); out.twoOps = { confirms: window.__confirms, msgs: window.__msgs, closed: !S.docs().some(d => d.key === key) }; restoreConfirm(); await sleep(400);
// 重开（路径稳定）：页面应当都在
await S.loadSnapshot(mk({ 0: { 0: C('b') } }, 'TwoPages'), 'TwoPages.xlsx', { name: 'TwoPages.xlsx', path: '/tmp/qa2-TwoPages.xlsx' });
await sleep(1200);
out.twoOps.pagesAfterReopen = S.pages().map(p => p.title);
// C) 建一张再改名（也是 2 次页面操作）
await S.loadSnapshot(mk({ 0: { 0: C('c') } }, 'RenamePage'), 'RenamePage.xlsx', { name: 'RenamePage.xlsx', path: '/tmp/qa2-RenamePage.xlsx' });
await sleep(1000);
key = S.docs().slice(-1)[0].key;
const pg = await page('要改名的页面'); await sleep(700);
await S.runTask('page-update', { id: pg.id, title: '改过名' }); await sleep(1200);
stubConfirm(true); await S.closeDoc(key); out.renameOp = { confirms: window.__confirms, msgs: window.__msgs, closed: !S.docs().some(d => d.key === key) }; restoreConfirm(); await sleep(400);
await S.loadSnapshot(mk({ 0: { 0: C('c') } }, 'RenamePage'), 'RenamePage.xlsx', { name: 'RenamePage.xlsx', path: '/tmp/qa2-RenamePage.xlsx' });
await sleep(1200);
out.renameOp.pagesAfterReopen = S.pages().map(p => p.title);
return out;
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("P5I_pages_after_discard_unsaved_cells")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const st = mkState(await xlsxBytes({ 0: { 0: C('v1') } }, 'UnsavedCells'), 'UnsavedCells.xlsx');
await openHandle(st);
const key = S.docs().slice(-1)[0].key;
// 让内存快照带上“未保存的单元格修改”：改一格 → 切到另一个标签再切回（captureActive 会把实时快照写回 doc.snapshot）
api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('未保存的修改');
await sleep(900);
await S.loadSnapshot(mk({ 0: { 0: C('other') } }, 'OtherDoc'), 'OtherDoc.xlsx', null); await sleep(1000);
await S.switchDoc(key); await sleep(1000);
const dirtyAtPageCreate = S.docs().find(d => d.key === key)?.dirty;
await page('未保存单元格时建的页面'); await sleep(1400);
// 关闭并放弃未保存修改（confirm=true）
stubConfirm(true); await S.closeDoc(key);
const confirms = window.__confirms; const msgs = window.__msgs; restoreConfirm(); await sleep(600);
// 磁盘文件没有被保存过，重开同一个文件：页面能不能找回？
await openHandle(st);
const pagesAfterReopen = S.pages().map(p => p.title);
const rows = await identityRows();
const sh = api.getActiveWorkbook().getActiveSheet();
return { dirtyAtPageCreate, confirms, msgs, pagesAfterReopen, identityRows: rows.map(r => r.titles),
  reopenedB2: String(sh.getRange('B2').getValue()), fileBytes: st.bytes.length };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


if __name__ == "__main__":
    run(PROBES)
