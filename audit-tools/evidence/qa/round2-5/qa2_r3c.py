#!/usr/bin/env python3
"""QA 第三轮：B-1 的关键假设压力测试——"页面之外的修改一定会清掉 pagesOnlyDirty 标记"。

命令层（ctx.markDirty）本身不清标记，靠的是 Univer 的 mutation 回调
（App.tsx 里 cmdService.onCommandExecuted 的 MUTATION 分支会 delete pagesOnlyDirty）。
这里对每个写命令走一遍：建页面 → 命令修改 → 再建页面 → 关闭。
- 若命令真的改了文档却没清标记，第二次建页面会把标记留下，关闭时就会静默跳过确认（数据丢失）。
- 期望：所有 ok=true 的命令都让关闭弹确认（confirms>=1）。
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_r3c.py
"""
import sys

sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run  # noqa: E402


@probe("R3L_command_paths_clear_page_marker")
def _():
    return r"""
try {
const clearPageDb = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetx-pages', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    q.onupgradeneeded = () => { const d = q.result; if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages', { keyPath: 'doc' }); if (!d.objectStoreNames.contains('pagesByIdentity')) d.createObjectStore('pagesByIdentity', { keyPath: 'identity' }); }; });
  await new Promise((res, rej) => { const tx = db.transaction(['pages', 'pagesByIdentity'], 'readwrite'); tx.objectStore('pages').clear(); tx.objectStore('pagesByIdentity').clear(); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
  db.close();
};
const closeAll = async () => { const oc = window.confirm; window.confirm = () => true; try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = () => false; } await sleep(300); };
const forceClose = async (key) => { if (!S.docs().some(d => d.key === key)) return; const oc = window.confirm; window.confirm = () => true; try { await S.closeDoc(key); } catch (e) {} finally { window.confirm = oc; } await sleep(300); };
const stub = (ret) => { window.__confirms = 0; window.confirm = () => { window.__confirms++; return ret; }; };
const page = (t) => S.runTask('page-create', { title: t, html: '<!doctype html><html><body>' + t + '</body></html>' });
await clearPageDb(); await closeAll();
const cases = [
  ['range.write', { 0: { 0: C('a') } }, 'range.write', { startRow: 1, startCol: 1, values: [['x']] }],
  ['range.clear', { 0: { 0: C('a') }, 1: { 0: C('b') } }, 'range.clear', { range: 'A1:A2' }],
  ['format.set', { 0: { 0: C('a') } }, 'format.set', { range: 'A1:B1', style: { bold: true } }],
  ['format.merge', { 0: { 0: C('a') } }, 'format.merge', { range: 'A1:B1' }],
  ['format.beautifyHeader', { 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('x'), 1: C(1) } }, 'format.beautifyHeader', {}],
  ['data.text2num', { 0: { 0: C('1,000') }, 1: { 0: C('2,000') } }, 'data.text2num', {}],
  ['data.sort', { 0: { 0: C('b'), 1: C(2) }, 1: { 0: C('a'), 1: C(1) } }, 'data.sort', { range: 'A1:B2', direction: 'asc' }],
  ['sheet.create', { 0: { 0: C('v') } }, 'sheet.create', { name: '新表' }],
  ['sheet.delete', { 0: { 0: C('v') } }, 'sheet.delete', { name: '表二' }, [{ id: 's2', name: '表二', cells: { 0: { 0: C('x') } } }]],
];
const out = [];
for (let i = 0; i < cases.length; i++) {
  const [label, cells, id, params, extra] = cases[i];
  const name = 'R3L_' + i + '_' + id.replace(/\W/g, '_');
  const snap = mk(cells, name, extra ? { extraSheets: extra } : {});
  await S.loadSnapshot(snap, name + '.xlsx', { name: name + '.xlsx', path: '/tmp/qa2-r3-' + name + '.xlsx' });
  await sleep(1200);
  const key = S.docs().slice(-1)[0].key;
  await page(label + ' 页面一'); await sleep(1100);
  let res = null;
  try { res = await S.runCommand(id, params); } catch (e) { res = { ok: false, message: String(e?.message ?? e) }; }
  await sleep(900);
  await page(label + ' 页面二'); await sleep(1200);
  stub(false); await S.closeDoc(key);
  const rec = { label, ok: !!res?.ok, message: res?.message ?? null,
    confirms: window.__confirms, closed: !S.docs().some(d => d.key === key) };
  window.confirm = () => false;
  out.push(rec);
  await forceClose(key);
}
return { cases: out, suspicious: out.filter(r => r.ok && r.confirms === 0) };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


if __name__ == "__main__":
    run(PROBES)
