#!/usr/bin/env python3
"""QA 第三轮追加：没有 ref 的文档“首次保存为文件”后，页面是否跟着新文件的身份走（缓存身份 A→B 的另一条路径）。

- R3K1：内存文档（无 ref）建页面 → ⌘S 选一个保存位置（假句柄 B）→ 关闭 → 打开 B，页面在。
- R3K2：同上，保存后再建一张页面 → 关闭 → 打开 B，两张页面都在；旧的无名标签不会把页面留在无主状态。
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_r3b.py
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
  try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = () => false; }
  await sleep(400);
};
const stubConfirm = (ret) => { window.__confirms = 0; window.__msgs = []; window.confirm = (m) => { window.__confirms++; window.__msgs.push(String(m).slice(0, 100)); return ret; }; };
const restoreConfirm = () => { window.confirm = () => false; };
const forceClose = async (key) => { if (!S.docs().some(d => d.key === key)) return; const oc = window.confirm; window.confirm = () => true; try { await S.closeDoc(key); } catch (e) {} finally { window.confirm = oc; } await sleep(300); };
const mkState = (name) => {
  const st = { bytes: new Uint8Array(0), lastModified: 1700000000000, name, writes: 0 };
  st.handle = { name, kind: 'file', isSameEntry: async () => false,
    getFile: async () => new File([st.bytes], name, { lastModified: st.lastModified }),
    createWritable: async () => { const chunks = []; return { write: async (b) => { chunks.push(new Uint8Array(b)); },
      close: async () => { const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let off = 0; for (const c of chunks) { out.set(c, off); off += c.length; } st.bytes = out; st.lastModified += 1000; st.writes++; } }; } };
  return st;
};
const openHandle = async (st) => {
  const files = await import('/src/files.ts');
  window.showOpenFilePicker = async () => [st.handle];
  const r = await files.openFile();
  await S.loadSnapshot(r.snapshot, r.name, r.ref); await sleep(1100);
  return r;
};
const page = (t) => S.runTask('page-create', { title: t, html: '<!doctype html><html><body>' + t + '</body></html>' });
"""


@probe("R3K1_memory_first_save")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
await S.loadSnapshot(mk({ 0: { 0: C('mem') } }, 'R3K_Mem'), 'R3K_Mem.xlsx', null); await sleep(1200);
const key = S.docs().slice(-1)[0].key;
await page('首次保存前页面'); await sleep(1200);
const stB = mkState('R3K1_Saved.xlsx');
window.showSaveFilePicker = async () => stB.handle;
const saved = await S.runTask('save'); await sleep(1500);
const renamed = S.docs().slice(-1)[0]?.name === 'R3K1_Saved.xlsx';
stubConfirm(false); await S.closeDoc(key);
const confirms = window.__confirms; const closed = !S.docs().some(d => d.key === key); restoreConfirm();
await sleep(500);
await openHandle(stB);
return { renamed, saved, writes: stB.writes, confirms, closed, pagesAfterReopen: S.pages().map(p => p.title) };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("R3K2_memory_first_save_then_page")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
await S.loadSnapshot(mk({ 0: { 0: C('mem') } }, 'R3K_Mem2'), 'R3K_Mem2.xlsx', null); await sleep(1200);
const key = S.docs().slice(-1)[0].key;
await page('保存前页面'); await sleep(1200);
const stB = mkState('R3K2_Saved.xlsx');
window.showSaveFilePicker = async () => stB.handle;
await S.runTask('save'); await sleep(1600);
const renamed = S.docs().slice(-1)[0]?.name === 'R3K2_Saved.xlsx';
const dirtyAfterSave = S.docs().find(d => d.key === key)?.dirty;
await page('保存后页面'); await sleep(1300);
stubConfirm(false); await S.closeDoc(key);
const confirms = window.__confirms; const closed = !S.docs().some(d => d.key === key); restoreConfirm();
await sleep(500);
await openHandle(stB);
return { renamed, dirtyAfterSave, confirms, closed, pagesAfterReopen: S.pages().map(p => p.title) };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


if __name__ == "__main__":
    run(PROBES)
