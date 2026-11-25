#!/usr/bin/env python3
"""QA 第四轮：复核 `pagesOnly` 会话字段 + closeDoc 页面列表兜底。

A 方向（该弹不弹）：刷新恢复后，确实有未保存单元格/图表/动画修改的标签，关闭必须弹确认。
  R4A1 页面 → 改单元格 → 恢复点写入 → 刷新 → 关闭
  R4A2 页面 → 刷新 → 改单元格 → 关闭
  R4A3 页面 → 建图表 → 刷新 → 关闭
  R4A4 页面 → 建动画 → 刷新 → 关闭
  R4A5/6/7/8 页面 → runTask 写任务（write-range / formula-write / conditional-format / sort）→ 刷新 → 关闭
  R4A9 旧版本恢复点（没有 pagesOnly 字段）→ 刷新 → 关闭（应弹）
B 方向（页面丢失）：刷新恢复后的关闭/保存/另存为/切换/释放组合，页面都不能被空列表盖掉。
  R4B1 刷新后直接关闭后台页面标签（Fix11 场景）
  R4B2 刷新后切到它再关闭
  R4B3 刷新后 ⌘S（无句柄，走另存为）→ 关闭
  R4B4 刷新后工具栏另存为 → 关闭
  R4B5 刷新后再建一张页面 → 关闭
  R4B6 刷新两次（恢复点被重写）→ 关闭
  R4B7 两个标签各有页面 → 刷新后分别关闭
  R4B8 内存文档只有页面改动 → 刷新后关闭
  R4B9 刷新后后台标签被 LRU 释放 → 关闭（pages 列表拿不到时不写空列表）
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_r4.py
"""
import json
import sys
import time

sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js  # noqa: E402

STAMP = "{ mtime: 1700000000000, size: 7000 }"

SETUP_HEAD = r"""
const files = await import('/src/files.ts');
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
const closeAll = async () => {
  const oc = window.confirm; window.confirm = () => true;
  try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = () => false; }
  await sleep(300);
};
const ref = (name) => ({ name: name + '.xlsx', stamp: """ + STAMP + r""" });
const loadDoc = async (name, cells) => {
  await S.loadSnapshot(mk(cells ?? { 0: { 0: C('v') } }, name), name + '.xlsx', { name: name + '.xlsx', stamp: """ + STAMP + r""" });
  await sleep(1200);
  return S.docs().slice(-1)[0].key;
};
const page = (t) => S.runTask('page-create', { title: t, html: '<!doctype html><html><body>' + t + '</body></html>' });
const sessionFlags = async () => {
  const s = await files.loadSession();
  return (s?.docs ?? []).map(d => ({ name: d.name, dirty: !!d.dirty, pagesOnly: !!d.pagesOnly,
    pages: (d.snapshot?.__pages ?? []).map(p => p.title) }));
};
"""

ACT_HEAD = r"""
const files = await import('/src/files.ts');
const refR = (name) => ({ name: name + '.xlsx', stamp: """ + STAMP + r""" });
const closeByName = async (name, ret) => {
  const d = S.docs().find(x => x.name === name + '.xlsx');
  if (!d) return { found: false, docs: S.docs().map(x => x.name) };
  window.__confirms = 0; window.__msgs = [];
  window.confirm = (m) => { window.__confirms++; window.__msgs.push(String(m).slice(0, 80)); return ret; };
  await S.closeDoc(d.key);
  const stillOpen = S.docs().some(x => x.key === d.key);
  window.confirm = () => false;
  return { found: true, confirms: window.__confirms, msgs: window.__msgs, stillOpen, closed: !stillOpen };
};
const forceCloseByName = async (name) => {
  const d = S.docs().find(x => x.name === name + '.xlsx');
  if (!d) return;
  const oc = window.confirm; window.confirm = () => true;
  try { await S.closeDoc(d.key); } catch (e) {} finally { window.confirm = oc; }
  await sleep(400);
};
const reopen = async (name, cells, pagesExpected) => {
  await S.loadSnapshot(mk(cells ?? { 0: { 0: C('v') } }, name), name + '.xlsx', refR(name));
  await sleep(1400);
  return S.pages().map(p => p.title);
};
const page = (t) => S.runTask('page-create', { title: t, html: '<!doctype html><html><body>' + t + '</body></html>' });
const switchTo = async (name) => {
  const d = S.docs().find(x => x.name === name + '.xlsx');
  if (!d) return { found: false };
  await S.switchDoc(d.key); await sleep(1300);
  return { found: true, pages: S.pages().map(p => p.title) };
};
"""


def reload_wait(send, ev, min_docs=1, timeout=40):
    send("Page.reload", {"ignoreCache": False})
    deadline = time.time() + timeout
    ready = False
    while time.time() < deadline:
        time.sleep(0.6)
        try:
            if ev("!!(window.__SHEETX__ && window.__SHEETX__.api && typeof window.__SHEETX__.runTask === 'function')"):
                ready = True
                break
        except Exception:
            pass
    if not ready:
        raise RuntimeError("刷新后页面未就绪")
    last = None
    for _ in range(20):
        time.sleep(0.6)
        try:
            cur = ev("JSON.stringify(window.__SHEETX__.docs().map(d => ({ name: d.name, dirty: d.dirty })))")
            cur = json.loads(cur) if isinstance(cur, str) else cur
        except Exception:
            continue
        if cur and len(cur) >= min_docs and cur == last:
            break
        last = cur
    time.sleep(1.0)
    return ev(r"""JSON.stringify({
      docs: window.__SHEETX__.docs().map(d => ({ name: d.name, dirty: d.dirty })),
      active: document.querySelector('.doc-tab.active .doc-tab-name')?.textContent?.trim() ?? null,
      toast: document.querySelector('.toast')?.textContent ?? null,
    })""")


def reload_probe(setup_body, action_body, min_docs=1):
    """返回一个 (send, ev) 探针函数：setup → 刷新 → action。"""
    def make(send, ev):
        pre = ev(js(SETUP_HEAD + setup_body))
        post = reload_wait(send, ev, min_docs=min_docs)
        act = ev(js(ACT_HEAD + action_body))
        return {"beforeRefresh": pre, "afterRefresh": post, "after": act}
    return make


# ---------------------------------------------------------------- A 方向：该弹必须弹
PROBES["R4A1_page_then_cell_then_refresh"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await loadDoc('R4A1');
await page('A1 页面'); await sleep(900);
api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('cell-edit');
await sleep(3300);
return { flags: await sessionFlags(), docs: S.docs().map(d => ({ name: d.name, dirty: d.dirty })) };
""", r"""
const c = await closeByName('R4A1', false);
const pages = c.stillOpen ? (await (async () => { await forceCloseByName('R4A1'); return await reopen('R4A1'); })()) : await reopen('R4A1');
return { close: c, pagesAfterReopen: pages };
""")

PROBES["R4A2_refresh_then_cell"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await loadDoc('R4A2');
await page('A2 页面'); await sleep(3300);
return { flags: await sessionFlags() };
""", r"""
api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('cell-after-refresh');
await sleep(1000);
const c = await closeByName('R4A2', false);
if (c.stillOpen) await forceCloseByName('R4A2');
const pages = await reopen('R4A2');
return { close: c, pagesAfterReopen: pages };
""")

PROBES["R4A3_page_then_chart"] = reload_probe(r"""
await clearPageDb(); await closeAll();
const data = { 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) } };
await loadDoc('R4A3', data);
const sh = api.getActiveWorkbook().getActiveSheet(); sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(300);
await page('A3 页面'); await sleep(700);
await S.runTask('chart-create', { range: 'A1:B3', kind: 'bar', title: '图表' }); await sleep(800);
await sleep(3000);
return { flags: await sessionFlags() };
""", r"""
const c = await closeByName('R4A3', false);
if (c.stillOpen) await forceCloseByName('R4A3');
const data = { 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) } };
const pages = await reopen('R4A3', data);
return { close: c, pagesAfterReopen: pages };
""")

PROBES["R4A4_page_then_anim"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await loadDoc('R4A4');
await page('A4 页面'); await sleep(700);
await S.runTask('animate-create', { kind: 'sine', title: '动画' }); await sleep(800);
await sleep(3000);
return { flags: await sessionFlags() };
""", r"""
const c = await closeByName('R4A4', false);
if (c.stillOpen) await forceCloseByName('R4A4');
const pages = await reopen('R4A4');
return { close: c, pagesAfterReopen: pages };
""")

PROBES["R4A5_page_then_write_range"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await loadDoc('R4A5');
await page('A5 页面'); await sleep(700);
await S.runTask('write-range', { startRow: 2, startCol: 1, values: [['task-write']] }); await sleep(900);
await sleep(3000);
return { flags: await sessionFlags() };
""", r"""
const c = await closeByName('R4A5', false);
if (c.stillOpen) await forceCloseByName('R4A5');
const pages = await reopen('R4A5');
return { close: c, pagesAfterReopen: pages };
""")

PROBES["R4A6_page_then_formula_write"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await loadDoc('R4A6');
await page('A6 页面'); await sleep(700);
await S.runTask('formula-write', { range: 'B2', formula: '=1+1' }); await sleep(900);
await sleep(3000);
return { flags: await sessionFlags() };
""", r"""
const c = await closeByName('R4A6', false);
if (c.stillOpen) await forceCloseByName('R4A6');
const pages = await reopen('R4A6');
return { close: c, pagesAfterReopen: pages };
""")

PROBES["R4A7_page_then_conditional_format"] = reload_probe(r"""
await clearPageDb(); await closeAll();
const nums = { 0: { 0: C('值') }, 1: { 0: C(10) }, 2: { 0: C(20) }, 3: { 0: C(30) } };
await loadDoc('R4A7', nums);
const sh = api.getActiveWorkbook().getActiveSheet(); sh.setActiveRange(sh.getRange(1, 0, 3, 1)); await sleep(300);
await page('A7 页面'); await sleep(700);
await S.runTask('conditional-format', { action: 'highRed' }); await sleep(900);
await sleep(3000);
return { flags: await sessionFlags() };
""", r"""
const c = await closeByName('R4A7', false);
if (c.stillOpen) await forceCloseByName('R4A7');
const nums = { 0: { 0: C('值') }, 1: { 0: C(10) }, 2: { 0: C(20) }, 3: { 0: C(30) } };
const pages = await reopen('R4A7', nums);
return { close: c, pagesAfterReopen: pages };
""")

PROBES["R4A8_page_then_sort"] = reload_probe(r"""
await clearPageDb(); await closeAll();
const data = { 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('b'), 1: C(2) }, 2: { 0: C('a'), 1: C(1) } };
await loadDoc('R4A8', data);
await page('A8 页面'); await sleep(700);
await S.runTask('sort', { range: 'A1:B3', direction: 'asc' }); await sleep(1200);
await sleep(3000);
return { flags: await sessionFlags() };
""", r"""
const c = await closeByName('R4A8', false);
if (c.stillOpen) await forceCloseByName('R4A8');
const data = { 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('b'), 1: C(2) }, 2: { 0: C('a'), 1: C(1) } };
const pages = await reopen('R4A8', data);
return { close: c, pagesAfterReopen: pages };
""")

PROBES["R4A9_old_session_without_pagesOnly"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await loadDoc('R4A9');
await page('A9 页面'); await sleep(3300);
const s = await files.loadSession();
const docs = (s?.docs ?? []).map(({ pagesOnly, ...rest }) => rest);
await files.saveSession(docs, s?.activeName);
await sleep(400);
const again = await files.loadSession();
return { stripped: (again?.docs ?? []).map(d => ({ name: d.name, dirty: !!d.dirty, hasPagesOnlyField: Object.prototype.hasOwnProperty.call(d, 'pagesOnly'), pages: (d.snapshot?.__pages ?? []).map(p => p.title) })) };
""", r"""
const c = await closeByName('R4A9', false);
if (c.stillOpen) await forceCloseByName('R4A9');
const pages = await reopen('R4A9');
return { close: c, pagesAfterReopen: pages };
""")


# ---------------------------------------------------------------- B 方向：页面不能丢
PROBES["R4B1_close_bg_after_refresh"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await loadDoc('R4B1');
await page('B1 页面'); await sleep(800);
await loadDoc('R4B1_Other');
await sleep(3200);
return { flags: await sessionFlags(), active: S.docs().slice(-1)[0]?.name };
""", r"""
const c = await closeByName('R4B1', false);
const pages = await reopen('R4B1');
return { close: c, pagesAfterReopen: pages };
""")

PROBES["R4B2_switch_then_close"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await loadDoc('R4B2');
await page('B2 页面'); await sleep(800);
await loadDoc('R4B2_Other');
await sleep(3200);
return { flags: await sessionFlags() };
""", r"""
const sw = await switchTo('R4B2');
const c = await closeByName('R4B2', false);
const pages = await reopen('R4B2');
return { switched: sw, close: c, pagesAfterReopen: pages };
""")

PROBES["R4B3_refresh_then_save_then_close"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await loadDoc('R4B3');
await page('B3 页面'); await sleep(3300);
return { flags: await sessionFlags() };
""", r"""
const st = { bytes: new Uint8Array(0), lastModified: 1700000000000 };
st.handle = { name: 'R4B3_Saved.xlsx', kind: 'file', isSameEntry: async () => false,
  getFile: async () => new File([st.bytes], 'R4B3_Saved.xlsx', { lastModified: st.lastModified }),
  createWritable: async () => { const chunks = []; return { write: async (b) => { chunks.push(new Uint8Array(b)); },
    close: async () => { const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let off = 0; for (const c of chunks) { out.set(c, off); off += c.length; } st.bytes = out; st.lastModified += 1000; } }; } };
window.showSaveFilePicker = async () => st.handle;
const saved = await S.runTask('save');
await sleep(1600);
const renamed = S.docs().some(d => d.name === 'R4B3_Saved.xlsx');
const c = renamed ? await closeByName('R4B3_Saved', false) : await closeByName('R4B3', false);
// 打开保存出来的文件
window.showOpenFilePicker = async () => [st.handle];
const r2 = await files.openFile();
await S.loadSnapshot(r2.snapshot, r2.name, r2.ref); await sleep(1400);
return { saved, renamed, close: c, pagesOfSavedFile: S.pages().map(p => p.title), savedSize: st.bytes.length };
""")

PROBES["R4B4_refresh_then_save_as_then_close"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await loadDoc('R4B4');
await page('B4 页面'); await sleep(3300);
return { flags: await sessionFlags() };
""", r"""
const st = { bytes: new Uint8Array(0), lastModified: 1700000000000 };
st.handle = { name: 'R4B4_Copy.xlsx', kind: 'file', isSameEntry: async () => false,
  getFile: async () => new File([st.bytes], 'R4B4_Copy.xlsx', { lastModified: st.lastModified }),
  createWritable: async () => { const chunks = []; return { write: async (b) => { chunks.push(new Uint8Array(b)); },
    close: async () => { const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let off = 0; for (const c of chunks) { out.set(c, off); off += c.length; } st.bytes = out; st.lastModified += 1000; } }; } };
window.showSaveFilePicker = async () => st.handle;
[...document.querySelectorAll('button')].find(b => b.title === '另存为')?.click();
let renamed = false;
for (let i = 0; i < 30; i++) { await sleep(300); renamed = S.docs().some(d => d.name === 'R4B4_Copy.xlsx'); if (renamed && st.bytes.length) break; }
await sleep(1200);
const c = renamed ? await closeByName('R4B4_Copy', false) : await closeByName('R4B4', false);
window.showOpenFilePicker = async () => [st.handle];
const r2 = await files.openFile();
await S.loadSnapshot(r2.snapshot, r2.name, r2.ref); await sleep(1400);
const pagesOfCopy = S.pages().map(p => p.title);
const pagesOfOriginal = await reopen('R4B4');
return { renamed, close: c, pagesOfCopy, pagesOfOriginal };
""")

PROBES["R4B5_refresh_then_new_page"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await loadDoc('R4B5');
await page('B5 页面一'); await sleep(3300);
return { flags: await sessionFlags() };
""", r"""
await page('B5 页面二'); await sleep(1300);
const c = await closeByName('R4B5', false);
const pages = await reopen('R4B5');
return { close: c, pagesAfterReopen: pages };
""")


@probe("R4B6_refresh_twice")
def _(send, ev):
    pre = ev(js(SETUP_HEAD + r"""
await clearPageDb(); await closeAll();
await loadDoc('R4B6');
await page('B6 页面'); await sleep(3300);
return { flags: await sessionFlags() };
"""))
    post1 = reload_wait(send, ev, min_docs=1)
    flags2 = ev(js(SETUP_HEAD + r"""
return { flags: await sessionFlags(), docs: S.docs().map(d => ({ name: d.name, dirty: d.dirty })) };
"""))
    post2 = reload_wait(send, ev, min_docs=1)
    act = ev(js(ACT_HEAD + r"""
const c = await closeByName('R4B6', false);
const pages = await reopen('R4B6');
return { close: c, pagesAfterReopen: pages };
"""))
    return {"beforeRefresh": pre, "afterFirstRefresh": post1, "flagsAfterFirstRefresh": flags2,
            "afterSecondRefresh": post2, "after": act}


PROBES["R4B7_two_tabs_refresh"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await loadDoc('R4B7_A');
await page('B7_A 页面'); await sleep(800);
await loadDoc('R4B7_B');
await page('B7_B 页面'); await sleep(3300);
return { flags: await sessionFlags() };
""", r"""
const cA = await closeByName('R4B7_A', false);
const cB = await closeByName('R4B7_B', false);
const pagesA = await reopen('R4B7_A');
const pagesB = await reopen('R4B7_B');
return { closeA: cA, closeB: cB, pagesWhenReopenA: pagesA, pagesWhenReopenB: pagesB };
""")

PROBES["R4B8_memory_doc_after_refresh"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await S.loadSnapshot(mk({ 0: { 0: C('mem') } }, 'R4B8_Mem'), 'R4B8_Mem.xlsx', null); await sleep(1200);
await page('B8 内存页面'); await sleep(3300);
return { flags: await sessionFlags(), docs: S.docs().map(d => ({ name: d.name, dirty: d.dirty })) };
""", r"""
const d = S.docs().find(x => x.name === 'R4B8_Mem.xlsx');
if (!d) return { found: false, docs: S.docs().map(x => x.name) };
window.__confirms = 0; window.confirm = () => { window.__confirms++; return false; };
await S.closeDoc(d.key);
const stillOpen = S.docs().some(x => x.key === d.key);
window.confirm = () => false;
if (stillOpen) { const oc = window.confirm; window.confirm = () => true; await S.closeDoc(d.key); window.confirm = oc; }
return { found: true, confirms: window.__confirms, stillOpen, closed: !S.docs().some(x => x.key === d.key), pagesInMemory: S.pages().map(p => p.title) };
""")

PROBES["R4B9_evict_after_refresh"] = reload_probe(r"""
await clearPageDb(); await closeAll();
await loadDoc('R4B9');
await page('B9 页面'); await sleep(800);
await loadDoc('R4B9_Other');
await sleep(3300);
return { flags: await sessionFlags() };
""", r"""
for (let i = 0; i < 6; i++) {
  await S.loadSnapshot(mk({ 0: { 0: C('o' + i) } }, 'R4B9_O' + i), 'R4B9_O' + i + '.xlsx', null);
  await sleep(650);
}
await sleep(700);
const target = S.docs().find(d => d.name === 'R4B9.xlsx');
const evicted = !!target?.evicted;
const c = await closeByName('R4B9', false);
const pages = await reopen('R4B9');
return { evicted, close: c, pagesAfterReopen: pages };
""")


if __name__ == "__main__":
    run(PROBES)
