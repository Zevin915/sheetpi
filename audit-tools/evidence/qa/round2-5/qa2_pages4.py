#!/usr/bin/env python3
"""QA2 追加回归：页面/动画在切换标签后是否还在（1.4 的页面版），以及切回后保存/重开是否仍能找回页面。

角度：页面归属同时按 key 和文件身份存，切标签时 applyDoc 会用 doc.snapshot.__pages 重置内存页面，
        这里验证它不会把刚建的页面冲掉。
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_pages4.py
"""
import sys

sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run  # noqa: E402


@probe("P5K_page_and_anim_tab_switch")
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
const st = { bytes: new Uint8Array(await (await import('/src/convert.ts')).snapshotToXlsx(mk({ 0: { 0: C('v') } }, 'SwitchPage'))), lastModified: 1700000000000, name: 'SwitchPage.xlsx' };
st.handle = { name: st.name, kind: 'file', isSameEntry: async () => false,
  getFile: async () => new File([st.bytes], st.name, { lastModified: st.lastModified }),
  createWritable: async () => { const chunks = []; return { write: async (b) => { chunks.push(new Uint8Array(b)); }, close: async () => { const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let off = 0; for (const c of chunks) { out.set(c, off); off += c.length; } st.bytes = out; st.lastModified += 1000; } }; } };
window.showOpenFilePicker = async () => [st.handle];
const files = await import('/src/files.ts');
const r = await files.openFile();
await S.loadSnapshot(r.snapshot, r.name, r.ref); await sleep(1100);
const key = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '页面A', html: '<!doctype html><html><body>A</body></html>' });
await S.runTask('animate-create', { kind: 'sine', title: '动画A' });
await sleep(1200);
const before = { pages: S.pages().map(p => p.title), anims: ((await S.getSnapshot()).__animations ?? []).length, dirty: S.docs().find(d => d.key === key)?.dirty };
// 切到另一个内存文档再切回来
await S.loadSnapshot(mk({ 0: { 0: C('other') } }, 'SwitchOther'), 'SwitchOther.xlsx', null); await sleep(900);
await S.switchDoc(key); await sleep(1200);
const afterSwitch = { pages: S.pages().map(p => p.title), anims: ((await S.getSnapshot()).__animations ?? []).length, dirty: S.docs().find(d => d.key === key)?.dirty };
// 切回后再建一张页面，再切一次
await S.runTask('page-create', { title: '页面B', html: '<!doctype html><html><body>B</body></html>' }); await sleep(1100);
const otherKey = S.docs().find(d => d.name === 'SwitchOther.xlsx').key;
await S.switchDoc(otherKey); await sleep(800);
await S.switchDoc(key); await sleep(1200);
const afterSecondSwitch = { pages: S.pages().map(p => p.title) };
// 保存 → 关闭 → 重开
await S.runTask('save'); await sleep(1500);
let confirms = 0; const oc = window.confirm; window.confirm = () => { confirms++; return true; };
await S.closeDoc(key);
window.confirm = oc; await sleep(500);
window.showOpenFilePicker = async () => [st.handle];
const r2 = await files.openFile();
await S.loadSnapshot(r2.snapshot, r2.name, r2.ref); await sleep(1500);
return { before, afterSwitch, afterSecondSwitch, confirmsOnClose: confirms,
  pagesAfterReopen: S.pages().map(p => p.title), sizeChanged: st.bytes.length > 0 };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


if __name__ == "__main__":
    run(PROBES)
