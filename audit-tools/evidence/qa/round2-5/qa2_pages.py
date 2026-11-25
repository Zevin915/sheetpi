#!/usr/bin/env python3
"""QA2 独立复核 · 修5（页面按文件身份找回）。

角度与开发方的 probe_fix_qa.py 不同：
  A) 只改页面、不改单元格 → 保存 → 关闭 → 重开（开发方只测了“改单元格后保存”）
  B) 连续两次“改单元格 + 保存” → 关闭 → 重开（测身份索引会不会在第二次保存后断链）
  C) 工具栏另存为 → 再改单元格并保存 → 关闭 → 打开另存为的文件（测另存为后的第二次换身份）
  D) 真实拖入路径（构造 DataTransfer 触发 window drop 事件）→ 关闭 → 再拖入同一文件
  E) 关闭确认矩阵：页面+单元格同时改动 / 只有页面改动（有路径 / 内存文档）
  F) 删除页面后重开：页面不能从旧身份索引里复活
  G) 页面功能回归：创建/列表/改名/打开（沙箱）/删除
运行：
  NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_pages.py
"""
import os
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
  await new Promise((res, rej) => {
    const tx = db.transaction(['pages', 'pagesByIdentity'], 'readwrite');
    tx.objectStore('pages').clear(); tx.objectStore('pagesByIdentity').clear();
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
  });
  db.close();
};
const identityRows = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetx-pages', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  try {
    return await new Promise((res, rej) => {
      const q = db.transaction('pagesByIdentity', 'readonly').objectStore('pagesByIdentity').getAll();
      q.onsuccess = () => res(q.result.map((r) => ({ identity: r.identity, titles: (r.pages ?? []).map((p) => p.title) })));
      q.onerror = () => rej(q.error);
    });
  } finally { db.close(); }
};
const closeAllDocs = async () => {
  const oc = window.confirm; window.confirm = () => true;
  try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = oc; }
  await sleep(400);
};
const stubConfirm = (ret) => { window.__confirms = 0; window.__msgs = []; window.confirm = (m) => { window.__confirms++; window.__msgs.push(String(m).slice(0, 100)); return ret; }; };
const restoreConfirm = () => { window.confirm = () => false; };
// 可写文件句柄：写入的字节成为下一次 getFile 的内容；isSameEntry=false 保证每次打开都是新标签
const mkState = (bytes, name) => {
  const st = { bytes: new Uint8Array(bytes), lastModified: 1700000000000, name };
  st.handle = {
    name, kind: 'file',
    isSameEntry: async () => false,
    getFile: async () => new File([st.bytes], name, { lastModified: st.lastModified }),
    createWritable: async () => {
      const chunks = [];
      return {
        write: async (b) => { chunks.push(new Uint8Array(b)); },
        close: async () => {
          const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let off = 0;
          for (const c of chunks) { out.set(c, off); off += c.length; }
          st.bytes = out; st.lastModified += 60000;
        },
      };
    },
  };
  return st;
};
const xlsxBytes = async (cells, name) => new Uint8Array(await (await import('/src/convert.ts')).snapshotToXlsx(mk(cells, name)));
const openHandle = async (st) => {
  const files = await import('/src/files.ts');
  window.showOpenFilePicker = async () => [st.handle];
  const r = await files.openFile();
  await S.loadSnapshot(r.snapshot, r.name, r.ref); await sleep(1000);
  return r;
};
"""


@probe("P5A_save_pages_only")
def _():
    return HELPERS + r"""
try {
const files = await import('/src/files.ts');
await clearPageDb(); await closeAllDocs();
const st = mkState(await xlsxBytes({ 0: { 0: C('v') } }, 'SaveOnly'), 'SaveOnly.xlsx');
const sizeBefore = st.bytes.length;
await openHandle(st);
const key1 = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '只改页面后保存', html: '<!doctype html><html><body>p</body></html>' });
await sleep(900); await sleep(1200);
const dirtyBeforeSave = S.docs().slice(-1)[0].dirty;
await S.runTask('save'); await sleep(1500);
const sizeAfter = st.bytes.length;
const rowsAfterSave = await identityRows();
stubConfirm(false);
await S.closeDoc(key1);
restoreConfirm();
const closed = !S.docs().some(d => d.key === key1);
const confirmsOnClose = window.__confirms;
await sleep(500);
await openHandle(st);
const pagesAfterReopen = S.pages().map(p => p.title);
return { sizeBefore, sizeAfter, sizeChanged: sizeBefore !== sizeAfter, dirtyBeforeSave, confirmsOnClose, closed,
  identityRows: rowsAfterSave.map(r => r.titles), pagesAfterReopen };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("P5B_two_saves")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const st = mkState(await xlsxBytes({ 0: { 0: C('v0') } }, 'TwoSaves'), 'TwoSaves.xlsx');
await openHandle(st);
const key1 = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '两次保存的页面', html: '<!doctype html><html><body>p</body></html>' });
await sleep(1200);
let sh = api.getActiveWorkbook().getActiveSheet();
sh.getRange('B2').setValue('第一次');
await sleep(700);
await S.runTask('save'); await sleep(1400);
const rows1 = await identityRows();
sh = api.getActiveWorkbook().getActiveSheet();
sh.getRange('B3').setValue('第二次');
await sleep(700);
await S.runTask('save'); await sleep(1600);
const rows2 = await identityRows();
const valuesAfterSecondSave = [String(sh.getRange('B2').getValue()), String(sh.getRange('B3').getValue())];
stubConfirm(false);
await S.closeDoc(key1);
restoreConfirm();
await sleep(500);
await openHandle(st);
const pagesAfterReopen = S.pages().map(p => p.title);
const sh2 = api.getActiveWorkbook().getActiveSheet();
return { identityRowsAfterSave1: rows1.map(r => r.titles), identityRowsAfterSave2: rows2.map(r => r.titles),
  valuesAfterSecondSave, confirmsOnClose: window.__confirms, pagesAfterReopen,
  reopenedValues: [String(sh2.getRange('B2').getValue()), String(sh2.getRange('B3').getValue())] };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("P5C_save_as_then_save")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const st = mkState(await xlsxBytes({ 0: { 0: C('v0') } }, 'BeforeAs'), 'BeforeAs.xlsx');
await openHandle(st);
await S.runTask('page-create', { title: '另存为后还要能找回', html: '<!doctype html><html><body>p</body></html>' });
await sleep(1200);
const saved = mkState(new Uint8Array(0), 'AfterAs.xlsx');
window.showSaveFilePicker = async () => saved.handle;
[...document.querySelectorAll('button')].find(b => b.title === '另存为')?.click();
let renamed = false;
for (let i = 0; i < 30; i++) { await sleep(400); renamed = S.docs().slice(-1)[0]?.name === 'AfterAs.xlsx'; if (renamed && saved.bytes.length) break; }
await sleep(1200);
const rowsAfterSaveAs = await identityRows();
// 另存为之后再改单元格、再保存（第二次换身份）
const sh = api.getActiveWorkbook().getActiveSheet();
sh.getRange('C5').setValue('另存为后的编辑');
await sleep(700);
await S.runTask('save'); await sleep(1600);
const rowsAfterSecondSave = await identityRows();
const key = S.docs().slice(-1)[0].key;
stubConfirm(false);
await S.closeDoc(key);
restoreConfirm();
await sleep(500);
// 打开另存为出来的文件
await openHandle(saved);
const pagesOfSavedAs = S.pages().map(p => p.title);
return { renamed, savedSize: saved.bytes.length, confirmsOnClose: window.__confirms,
  identityRowsAfterSaveAs: rowsAfterSaveAs.map(r => r.titles), identityRowsAfterSecondSave: rowsAfterSecondSave.map(r => r.titles),
  pagesOfSavedAs, statusAfterSave: document.querySelector('.status')?.textContent ?? null };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("P5D_dragdrop_reopen")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const bytes = await xlsxBytes({ 0: { 0: C('拖入') } }, 'Dropped');
const dropFile = (b, name) => {
  const dt = new DataTransfer();
  dt.items.add(new File([b], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', lastModified: 1700000000000 }));
  window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
};
dropFile(bytes, 'Dropped.xlsx');
let doc = null;
for (let i = 0; i < 20; i++) { await sleep(400); doc = S.docs().slice(-1)[0]; if (doc?.name === 'Dropped.xlsx') break; }
const key1 = doc?.key;
const refInfo = (() => { const d = S.docs().find(x => x.key === key1); return { key: d?.key, name: d?.name }; })();
await S.runTask('page-create', { title: '拖入文件的页面', html: '<!doctype html><html><body>d</body></html>' });
await sleep(1200);
const rows1 = await identityRows();
stubConfirm(false);
await S.closeDoc(key1);
restoreConfirm();
const closedWithoutConfirm = window.__confirms === 0;
await sleep(600);
// 再拖入同一份内容（新的 File 对象，大小相同）
dropFile(bytes, 'Dropped.xlsx');
let doc2 = null;
for (let i = 0; i < 20; i++) { await sleep(400); doc2 = S.docs().slice(-1)[0]; if (doc2?.name === 'Dropped.xlsx' && doc2?.key !== key1) break; }
await sleep(600);
const pagesAfterRedrop = S.pages().map(p => p.title);
return { openedName: doc?.name, key1, key2: doc2?.key, newKey: doc2?.key !== key1,
  identityRows: rows1.map(r => r.titles), closedWithoutConfirm, pagesAfterRedrop, confirmsOnClose: window.__confirms };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("P5E_close_confirm_matrix")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const out = {};
// 1) 页面 + 单元格同时改动：必须弹确认；确认取消时标签还在
await S.loadSnapshot(mk({ 0: { 0: C('m') } }, 'MixDirty'), 'MixDirty.xlsx', { name: 'MixDirty.xlsx', path: '/tmp/qa2-MixDirty.xlsx' });
await sleep(800);
const k1 = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '混合改动', html: '<!doctype html><html><body>m</body></html>' });
await sleep(700);
api.getActiveWorkbook().getActiveSheet().getRange('B1').setValue('cell edit');
await sleep(600);
stubConfirm(false);
await S.closeDoc(k1);
out.mixedDirty = { confirms: window.__confirms, stillOpen: S.docs().some(d => d.key === k1) };
restoreConfirm();
await sleep(300);
// 2) 只有页面改动、有稳定路径：不弹确认、直接关（页面已落盘，重开能找回）
await S.loadSnapshot(mk({ 0: { 0: C('p') } }, 'PageOnlyPath'), 'PageOnlyPath.xlsx', { name: 'PageOnlyPath.xlsx', path: '/tmp/qa2-PageOnlyPath.xlsx' });
await sleep(800);
const k2 = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '只有页面', html: '<!doctype html><html><body>p</body></html>' });
await sleep(900); await sleep(900);
stubConfirm(false);
await S.closeDoc(k2);
out.pageOnlyPath = { confirms: window.__confirms, closed: !S.docs().some(d => d.key === k2) };
restoreConfirm();
await sleep(300);
// 3) 只有页面改动、内存文档：按既有约定不弹（页面在会话快照里）
await S.loadSnapshot(mk({ 0: { 0: C('mem') } }, 'MemDoc'), 'MemDoc.xlsx', null);
await sleep(700);
const k3 = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '内存文档的页面', html: '<!doctype html><html><body>m</body></html>' });
await sleep(900); await sleep(900);
stubConfirm(false);
await S.closeDoc(k3);
out.pageOnlyMemory = { confirms: window.__confirms, closed: !S.docs().some(d => d.key === k3) };
restoreConfirm();
await sleep(300);
// 4) 只有单元格改动：必须弹确认
await S.loadSnapshot(mk({ 0: { 0: C('c') } }, 'CellDirty'), 'CellDirty.xlsx', { name: 'CellDirty.xlsx', path: '/tmp/qa2-CellDirty.xlsx' });
await sleep(800);
const k4 = S.docs().slice(-1)[0].key;
api.getActiveWorkbook().getActiveSheet().getRange('B1').setValue('x');
await sleep(600);
stubConfirm(false);
await S.closeDoc(k4);
out.cellDirty = { confirms: window.__confirms, stillOpen: S.docs().some(d => d.key === k4) };
restoreConfirm();
// 5) 干净文档：不弹确认
await S.loadSnapshot(mk({ 0: { 0: C('clean') } }, 'CleanDoc'), 'CleanDoc.xlsx', { name: 'CleanDoc.xlsx', path: '/tmp/qa2-CleanDoc.xlsx' });
await sleep(800);
const k5 = S.docs().slice(-1)[0].key;
stubConfirm(false);
await S.closeDoc(k5);
out.clean = { confirms: window.__confirms, closed: !S.docs().some(d => d.key === k5) };
restoreConfirm();
return out;
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("P5F_delete_no_resurrect")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const st = mkState(await xlsxBytes({ 0: { 0: C('del') } }, 'DeletePage'), 'DeletePage.xlsx');
await openHandle(st);
const key1 = S.docs().slice(-1)[0].key;
const pg = await S.runTask('page-create', { title: '会被删除的页面', html: '<!doctype html><html><body>x</body></html>' });
await sleep(1200);
const before = await identityRows();
await S.runTask('page-delete', { id: pg.id });
await sleep(1200);
const afterDelete = await identityRows();
stubConfirm(false);
await S.closeDoc(key1);
restoreConfirm();
await sleep(500);
await openHandle(st);
const pagesAfterReopen = S.pages().map(p => p.title);
return { identityBeforeDelete: before.map(r => r.titles), identityAfterDelete: afterDelete.map(r => r.titles),
  confirmsOnClose: window.__confirms, pagesAfterReopen };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("P5G_page_feature_regression")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
await S.loadSnapshot(mk({ 0: { 0: C('p') } }, 'PageFeature'), 'PageFeature.xlsx', null);
await sleep(800);
const a = await S.runTask('page-create', { title: '页面一', html: '<!doctype html><html><body>1</body></html>' });
const b = await S.runTask('page-create', { title: '页面二', html: '<!doctype html><html><body>2</body></html>' });
await sleep(700);
const listed = (await S.runTask('page-list', {})).pages.map(p => p.title);
const upd = await S.runTask('page-update', { id: a.id, title: '页面一改' });
await sleep(500);
const opened = await S.runTask('page-open', { id: b.id });
await sleep(1200);
const overlay = document.querySelector('.page-overlay');
const iframe = overlay?.querySelector('iframe');
const sandbox = iframe?.getAttribute('sandbox') ?? null;
// 导出 HTML：拦截 anchor.click，只记录下载名和 blob 大小，不真的写盘
const downloads = [];
const origClick = HTMLAnchorElement.prototype.click;
const origCreate = URL.createObjectURL;
HTMLAnchorElement.prototype.click = function () { downloads.push({ download: this.download, blob: this.href.startsWith('blob:') }); };
URL.createObjectURL = (blob) => { downloads.push({ blobSize: blob.size, type: blob.type }); return origCreate.call(URL, blob); };
[...document.querySelectorAll('.page-overlay button')].find(b2 => (b2.textContent || '').includes('导出 HTML'))?.click();
await sleep(400);
HTMLAnchorElement.prototype.click = origClick;
URL.createObjectURL = origCreate;
// 关闭页面浮层
[...document.querySelectorAll('.page-overlay button')].find(b2 => (b2.textContent || '').includes('返回表格'))?.click();
await sleep(600);
const del = await S.runTask('page-delete', { id: b.id });
await sleep(500);
const finalPages = (await S.runTask('page-list', {})).pages.map(p => p.title);
return { created: [a.title, b.title], listed, renamed: upd.title, opened: opened.opened,
  overlayShown: !!overlay, sandbox, downloads, deleted: del.deleted, finalPages };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


if __name__ == "__main__":
    run(PROBES)
