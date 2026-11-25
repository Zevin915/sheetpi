#!/usr/bin/env python3
"""QA 第三轮：复核 B-1 / B-2 两处修复 + 关闭确认矩阵与 6 种容易漏的组合。

覆盖：
  R3A 关闭确认矩阵（只改单元格 / 先改单元格再建页面 / 只改页面×路径·假句柄·内存 / 干净 / 读不到身份）
  R3B 页面 → 保存 → 再建页面 → 关闭
  R3C 页面 → 切标签再切回 → 关闭
  R3D 页面 → 标签被 LRU 释放 → 切回 → 再建页面 → 关闭
  R3E 建图表 / 动画（页面之外的修改）→ 再建页面 → 关闭（应弹）
  R3F 两个标签各自只改页面，分别关闭（都不弹、页面不串）
  R3G 页面改动后删除页面 → 关闭（不弹、重开无页面）
  R3H 命令层修改（ctx.markDirty 不清 pagesOnlyDirty）后再建页面 → 关闭（重点：是否静默丢修改）
  R3I 另存为后立刻关闭（缓存身份/索引迁移的竞态）
  R3J 另存为之后页面是否还会被旧文件认领（缓存身份有没有认错文件）
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_r3.py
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
const identityRows = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetx-pages', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  try { return await new Promise((res, rej) => { const q = db.transaction('pagesByIdentity', 'readonly').objectStore('pagesByIdentity').getAll();
    q.onsuccess = () => res(q.result.map(r => ({ identity: r.identity, titles: (r.pages ?? []).map(p => p.title) }))); q.onerror = () => rej(q.error); }); }
  finally { db.close(); }
};
const closeAllDocs = async () => {
  const oc = window.confirm; window.confirm = () => true;
  try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = () => false; }
  await sleep(400);
};
const stubConfirm = (ret) => { window.__confirms = 0; window.__msgs = []; window.confirm = (m) => { window.__confirms++; window.__msgs.push(String(m).slice(0, 100)); return ret; }; };
const restoreConfirm = () => { window.confirm = () => false; };
const forceClose = async (key) => {
  if (!S.docs().some(d => d.key === key)) return;
  const oc = window.confirm; window.confirm = () => true;
  try { await S.closeDoc(key); } catch (e) {} finally { window.confirm = oc; }
  await sleep(400);
};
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
const pathRef = (n) => ({ name: n + '.xlsx', path: '/tmp/qa2-r3-' + n + '.xlsx' });
const loadPathDoc = async (n, cells) => {
  await S.loadSnapshot(mk(cells ?? { 0: { 0: C('v') } }, n), n + '.xlsx', pathRef(n)); await sleep(1200);
  return S.docs().slice(-1)[0].key;
};
const openPathDoc = async (n, cells) => {
  await S.loadSnapshot(mk(cells ?? { 0: { 0: C('v') } }, n), n + '.xlsx', pathRef(n)); await sleep(1100);
  return S.docs().slice(-1)[0].key;
};
const page = (t) => S.runTask('page-create', { title: t, html: '<!doctype html><html><body>' + t + '</body></html>' });
"""


@probe("R3A_matrix")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const out = {};
// 1) 只改单元格 → 弹
let key = await loadPathDoc('M_CellOnly');
api.getActiveWorkbook().getActiveSheet().getRange('B1').setValue('cell-edit'); await sleep(700);
stubConfirm(false); await S.closeDoc(key);
out.cellOnly = { confirms: window.__confirms, stillOpen: S.docs().some(d => d.key === key) }; restoreConfirm();
await forceClose(key);
// 2) 先改单元格再建页面 → 弹
key = await loadPathDoc('M_CellThenPage');
api.getActiveWorkbook().getActiveSheet().getRange('B1').setValue('cell-edit'); await sleep(700);
await page('单元格后建的页面'); await sleep(1200);
stubConfirm(false); await S.closeDoc(key);
out.cellThenPage = { confirms: window.__confirms, stillOpen: S.docs().some(d => d.key === key), msgs: window.__msgs }; restoreConfirm();
await forceClose(key);
// 弹确认后页面没丢：重开
await openPathDoc('M_CellThenPage');
out.cellThenPage.pagesAfterReopen = S.pages().map(p => p.title);
// 3) 只改页面（路径文档）→ 不弹
key = await loadPathDoc('M_PagePath');
await page('路径页面的页面'); await sleep(1200);
stubConfirm(false); await S.closeDoc(key);
out.pageOnlyPath = { confirms: window.__confirms, closed: !S.docs().some(d => d.key === key) }; restoreConfirm();
await openPathDoc('M_PagePath');
out.pageOnlyPath.pagesAfterReopen = S.pages().map(p => p.title);
// 4) 只改页面（假句柄）→ 不弹
const stH = mkState(await xlsxBytes({ 0: { 0: C('h') } }, 'M_PageHandle'), 'M_PageHandle.xlsx');
await openHandle(stH);
key = S.docs().slice(-1)[0].key;
await page('句柄页面的页面'); await sleep(1200);
stubConfirm(false); await S.closeDoc(key);
out.pageOnlyHandle = { confirms: window.__confirms, closed: !S.docs().some(d => d.key === key) }; restoreConfirm();
await openHandle(stH);
out.pageOnlyHandle.pagesAfterReopen = S.pages().map(p => p.title);
// 5) 只改页面（内存文档）→ 不弹
await S.loadSnapshot(mk({ 0: { 0: C('m') } }, 'M_PageMem'), 'M_PageMem.xlsx', null); await sleep(1200);
key = S.docs().slice(-1)[0].key;
await page('内存文档的页面'); await sleep(1200);
stubConfirm(false); await S.closeDoc(key);
out.pageOnlyMemory = { confirms: window.__confirms, closed: !S.docs().some(d => d.key === key) }; restoreConfirm();
// 6) 干净文档 → 不弹
key = await loadPathDoc('M_Clean');
stubConfirm(false); await S.closeDoc(key);
out.clean = { confirms: window.__confirms, closed: !S.docs().some(d => d.key === key) }; restoreConfirm();
// 7) 读不到身份的假句柄 + 只改页面 → 弹（修5 原有行为）
const badHandle = { name: 'M_NoId.xlsx', kind: 'file', getFile: async () => { throw new Error('denied'); } };
await S.loadSnapshot(mk({ 0: { 0: C('n') } }, 'M_NoId'), 'M_NoId.xlsx', { name: 'M_NoId.xlsx', handle: badHandle });
await sleep(1000);
key = S.docs().slice(-1)[0].key;
await page('读不到身份的页面'); await sleep(1400);
stubConfirm(false); await S.closeDoc(key);
out.noIdentity = { confirms: window.__confirms, stillOpen: S.docs().some(d => d.key === key), msgs: window.__msgs }; restoreConfirm();
await forceClose(key);
return out;
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("R3B_page_save_page_close")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const st = mkState(await xlsxBytes({ 0: { 0: C('v') } }, 'R3B'), 'R3B.xlsx');
await openHandle(st);
const key = S.docs().slice(-1)[0].key;
await page('保存前页面'); await sleep(1200);
await S.runTask('save'); await sleep(1500);
const dirtyAfterSave = S.docs().find(d => d.key === key)?.dirty;
await page('保存后页面'); await sleep(1300);
stubConfirm(false); await S.closeDoc(key);
const confirms = window.__confirms; const closed = !S.docs().some(d => d.key === key); restoreConfirm();
await sleep(500);
await openHandle(st);
return { dirtyAfterSave, confirms, closed, pagesAfterReopen: S.pages().map(p => p.title), identityRows: (await identityRows()).map(r => r.titles) };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("R3C_page_switch_close")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const st = mkState(await xlsxBytes({ 0: { 0: C('v') } }, 'R3C'), 'R3C.xlsx');
await openHandle(st);
const key = S.docs().slice(-1)[0].key;
await page('切标签前的页面'); await sleep(1200);
await S.loadSnapshot(mk({ 0: { 0: C('o') } }, 'R3C_Other'), 'R3C_Other.xlsx', null); await sleep(900);
await S.switchDoc(key); await sleep(1200);
const pagesAfterSwitchBack = S.pages().map(p => p.title);
stubConfirm(false); await S.closeDoc(key);
const confirms = window.__confirms; const closed = !S.docs().some(d => d.key === key); restoreConfirm();
await sleep(500);
await openHandle(st);
return { pagesAfterSwitchBack, confirms, closed, pagesAfterReopen: S.pages().map(p => p.title) };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("R3D_page_evict_back_close")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const st = mkState(await xlsxBytes({ 0: { 0: C('v') } }, 'R3D'), 'R3D.xlsx');
await openHandle(st);
const key = S.docs().slice(-1)[0].key;
await page('被释放前页面一'); await sleep(1300);
for (let i = 0; i < 6; i++) {
  await S.loadSnapshot(mk({ 0: { 0: C('o' + i) } }, 'R3D_O' + i), 'R3D_O' + i + '.xlsx', null);
  await sleep(650);
}
await sleep(600);
const evicted = !!S.docs().find(d => d.key === key)?.evicted;
await S.switchDoc(key); await sleep(1300);
const pagesAfterBack = S.pages().map(p => p.title);
await page('释放后页面二'); await sleep(1300);
stubConfirm(false); await S.closeDoc(key);
const confirms = window.__confirms; const closed = !S.docs().some(d => d.key === key); restoreConfirm();
await sleep(500);
await openHandle(st);
return { evicted, pagesAfterBack, confirms, closed, pagesAfterReopen: S.pages().map(p => p.title) };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("R3E_chart_or_anim_then_page")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const out = {};
const data = { 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) } };
// 图表（页面之外的修改）→ 页面 → 关闭：应弹
let key = await loadPathDoc('R3E_Chart', data);
let sh = api.getActiveWorkbook().getActiveSheet();
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(300);
await S.runTask('chart-create', { range: 'A1:B3', kind: 'bar', title: '图表' }); await sleep(800);
await page('图表后的页面'); await sleep(1300);
stubConfirm(false); await S.closeDoc(key);
out.chartThenPage = { confirms: window.__confirms, stillOpen: S.docs().some(d => d.key === key) }; restoreConfirm();
await forceClose(key);
await openPathDoc('R3E_Chart', data);
out.chartThenPage.pagesAfterReopen = S.pages().map(p => p.title);
// 动画 → 页面 → 关闭：应弹
key = await loadPathDoc('R3E_Anim');
await S.runTask('animate-create', { kind: 'sine', title: '动画' }); await sleep(800);
await page('动画后的页面'); await sleep(1300);
stubConfirm(false); await S.closeDoc(key);
out.animThenPage = { confirms: window.__confirms, stillOpen: S.docs().some(d => d.key === key) }; restoreConfirm();
await forceClose(key);
await openPathDoc('R3E_Anim');
out.animThenPage.pagesAfterReopen = S.pages().map(p => p.title);
return out;
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("R3F_two_tabs_page_only")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const keyA = await loadPathDoc('R3F_A');
await page('A 的页面'); await sleep(1200);
const keyB = await loadPathDoc('R3F_B');
await page('B 的页面'); await sleep(1200);
stubConfirm(false); await S.closeDoc(keyA);
const a = { confirms: window.__confirms, closed: !S.docs().some(d => d.key === keyA) }; restoreConfirm();
await sleep(400);
stubConfirm(false); await S.closeDoc(keyB);
const b = { confirms: window.__confirms, closed: !S.docs().some(d => d.key === keyB) }; restoreConfirm();
await sleep(400);
await openPathDoc('R3F_A');
const pagesA = S.pages().map(p => p.title);
await openPathDoc('R3F_B');
const pagesB = S.pages().map(p => p.title);
return { closeA: a, closeB: b, pagesWhenReopenA: pagesA, pagesWhenReopenB: pagesB };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("R3G_page_delete_close")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const key = await loadPathDoc('R3G');
const pg = await page('会被删除的页面'); await sleep(1300);
await S.runTask('page-delete', { id: pg.id }); await sleep(1300);
stubConfirm(false); await S.closeDoc(key);
const confirms = window.__confirms; const closed = !S.docs().some(d => d.key === key); restoreConfirm();
await sleep(400);
await openPathDoc('R3G');
return { confirms, closed, pagesAfterReopen: S.pages().map(p => p.title), identityRows: (await identityRows()).map(r => r.titles) };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("R3H_command_edit_and_page")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const out = {};
// H1：页面 → 命令层写单元格（ctx.markDirty）→ 再建页面 → 关闭（B-1 之后这里会不会静默跳过确认）
let key = await loadPathDoc('R3H1');
await page('H1 页面一'); await sleep(1200);
const r1 = await S.runCommand('range.write', { startRow: 2, startCol: 1, values: [['cmd-edit-H1']] });
await sleep(800);
const valueBeforeClose = String(api.getActiveWorkbook().getActiveSheet().getRange('B3').getValue());
await page('H1 页面二'); await sleep(1300);
stubConfirm(false); await S.closeDoc(key);
out.pageCmdPageClose = { commandOk: !!r1?.ok, valueBeforeClose, confirms: window.__confirms,
  stillOpen: S.docs().some(d => d.key === key), closed: !S.docs().some(d => d.key === key) }; restoreConfirm();
const wasClosed = !S.docs().some(d => d.key === key);
await forceClose(key);
await openPathDoc('R3H1');
out.pageCmdPageClose.pagesAfterReopen = S.pages().map(p => p.title);
out.pageCmdPageClose.valueAfterReopen = String(api.getActiveWorkbook().getActiveSheet().getRange('B3').getValue());
// H2：页面 → 命令层写单元格 → 直接关闭（不经过第二次页面操作）
key = await loadPathDoc('R3H2');
await page('H2 页面'); await sleep(1200);
const r2 = await S.runCommand('range.write', { startRow: 2, startCol: 1, values: [['cmd-edit-H2']] });
await sleep(800);
stubConfirm(false); await S.closeDoc(key);
out.pageCmdClose = { commandOk: !!r2?.ok, confirms: window.__confirms,
  stillOpen: S.docs().some(d => d.key === key), closed: !S.docs().some(d => d.key === key) }; restoreConfirm();
await forceClose(key);
await openPathDoc('R3H2');
out.pageCmdClose.valueAfterReopen = String(api.getActiveWorkbook().getActiveSheet().getRange('B3').getValue());
out.pageCmdClose.pagesAfterReopen = S.pages().map(p => p.title);
// H3 对照：先命令层改单元格，再建页面 → 应弹（页面之外的修改在前）
key = await loadPathDoc('R3H3');
const r3 = await S.runCommand('range.write', { startRow: 2, startCol: 1, values: [['cmd-edit-H3']] });
await sleep(800);
await page('H3 页面'); await sleep(1300);
stubConfirm(false); await S.closeDoc(key);
out.cmdThenPage = { commandOk: !!r3?.ok, confirms: window.__confirms,
  stillOpen: S.docs().some(d => d.key === key), msgs: window.__msgs }; restoreConfirm();
await forceClose(key);
return out;
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("R3I_save_as_immediate_close")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const stA = mkState(await xlsxBytes({ 0: { 0: C('a') } }, 'R3I_A'), 'R3I_A.xlsx');
await openHandle(stA);
const key = S.docs().slice(-1)[0].key;
await page('另存为前的页面'); await sleep(1300);
const stB = mkState(new Uint8Array(0), 'R3I_B.xlsx');
window.showSaveFilePicker = async () => stB.handle;
[...document.querySelectorAll('button')].find(b => b.title === '另存为')?.click();
// 名字一变就立刻关闭，尽量与 indexPagesForSavedFile 抢时间
let renamed = false;
for (let i = 0; i < 60; i++) { await sleep(60); renamed = S.docs().slice(-1)[0]?.name === 'R3I_B.xlsx'; if (renamed) break; }
stubConfirm(false); await S.closeDoc(key);
const confirms = window.__confirms; const closed = !S.docs().some(d => d.key === key); restoreConfirm();
await sleep(2000);
const rows = (await identityRows()).map(r => r.titles);
await openHandle(stB);
const pagesB = S.pages().map(p => p.title);
await openHandle(stA);
const pagesA = S.pages().map(p => p.title);
return { renamed, confirms, closed, identityRows: rows, pagesOfSavedAs: pagesB, pagesOfOriginal: pagesA, savedSize: stB.bytes.length };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("R3J_save_as_then_more_pages")
def _():
    return HELPERS + r"""
try {
await clearPageDb(); await closeAllDocs();
const stA = mkState(await xlsxBytes({ 0: { 0: C('a') } }, 'R3J_A'), 'R3J_A.xlsx');
await openHandle(stA);
const key = S.docs().slice(-1)[0].key;
await page('另存为前页面'); await sleep(1300);
const stB = mkState(new Uint8Array(0), 'R3J_B.xlsx');
window.showSaveFilePicker = async () => stB.handle;
[...document.querySelectorAll('button')].find(b => b.title === '另存为')?.click();
let renamed = false;
for (let i = 0; i < 30; i++) { await sleep(300); renamed = S.docs().slice(-1)[0]?.name === 'R3J_B.xlsx'; if (renamed && stB.bytes.length) break; }
await sleep(1500);
// 另存为之后再建一张页面，然后关闭（此时标签已经关联 B）
await page('另存为后页面'); await sleep(1300);
stubConfirm(false); await S.closeDoc(key);
const confirms = window.__confirms; const closed = !S.docs().some(d => d.key === key); restoreConfirm();
await sleep(500);
await openHandle(stA);
const pagesA = S.pages().map(p => p.title);
await openHandle(stB);
const pagesB = S.pages().map(p => p.title);
return { renamed, confirms, closed, pagesOfOriginalA: pagesA, pagesOfSavedAsB: pagesB,
  identityRows: (await identityRows()).map(r => r.titles) };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


if __name__ == "__main__":
    run(PROBES)
