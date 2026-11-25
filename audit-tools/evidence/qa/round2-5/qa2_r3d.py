#!/usr/bin/env python3
"""QA 第三轮追加：页面-only 改动 → 刷新（会话恢复，文档带 dirty）→ 关闭，是否误弹确认。

说明：pagesOnlyDirtyRef 是内存里的 Set，刷新后为空；会话恢复回来的文档 dirty 标记为 true。
预期（修复目标）：页面已单独落盘、重开能找回，关闭不该弹确认。若弹了，就是同一类误弹的残留场景。
用拖入式 ref（name+stamp，可序列化）以便会话恢复能真的把它写进 IndexedDB。
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_r3d.py
"""
import json
import sys
import time

sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js  # noqa: E402

SETUP = r"""
const files = await import('/src/files.ts');
const clearPageDb = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetx-pages', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    q.onupgradeneeded = () => { const d = q.result; if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages', { keyPath: 'doc' }); if (!d.objectStoreNames.contains('pagesByIdentity')) d.createObjectStore('pagesByIdentity', { keyPath: 'identity' }); }; });
  await new Promise((res, rej) => { const tx = db.transaction(['pages', 'pagesByIdentity'], 'readwrite'); tx.objectStore('pages').clear(); tx.objectStore('pagesByIdentity').clear(); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
  db.close();
};
const closeAll = async () => { const oc = window.confirm; window.confirm = () => true; try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = () => false; } await sleep(300); };
await clearPageDb(); await closeAll();
const ref = { name: 'R3Refresh.xlsx', stamp: { mtime: 1700000000000, size: 7000 } };
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'R3Refresh'), 'R3Refresh.xlsx', { name: ref.name, stamp: { ...ref.stamp } });
await sleep(1200);
await S.runTask('page-create', { title: '刷新前的页面', html: '<!doctype html><html><body>x</body></html>' });
await sleep(3200);
const sess = await files.loadSession();
return { docs: S.docs().map(d => ({ name: d.name, dirty: d.dirty })),
  session: (sess?.docs ?? []).map(d => ({ name: d.name, dirty: !!d.dirty, pages: (d.snapshot?.__pages ?? []).map(p => p.title) })) };
"""


def wait_ready(ev, timeout=40):
    deadline = time.time() + timeout
    while time.time() < deadline:
        time.sleep(0.6)
        try:
            if ev("!!(window.__SHEETX__ && window.__SHEETX__.api && typeof window.__SHEETX__.runTask === 'function')"):
                return True
        except Exception:
            pass
    return False


@probe("R3M_page_only_restored_after_refresh")
def _(send, ev):
    pre = ev(js(SETUP))
    send("Page.reload", {"ignoreCache": False})
    if not wait_ready(ev):
        return {"before": pre, "error": "刷新后页面未就绪"}
    # 等会话恢复
    last = None
    for _ in range(20):
        time.sleep(0.6)
        try:
            cur = ev("JSON.stringify(window.__SHEETX__.docs().map(d => ({name:d.name,dirty:d.dirty})))")
            cur = json.loads(cur) if isinstance(cur, str) else cur
        except Exception:
            continue
        if cur and cur == last:
            break
        last = cur
    time.sleep(0.8)
    post = ev(r"""JSON.stringify({
      docs: window.__SHEETX__.docs().map(d => ({ name: d.name, dirty: d.dirty })),
      active: document.querySelector('.doc-tab.active .doc-tab-name')?.textContent?.trim() ?? null,
      toast: document.querySelector('.toast')?.textContent ?? null,
    })""")
    post = json.loads(post) if isinstance(post, str) else post
    close = ev(js(r"""
      const doc = S.docs().find(d => d.name === 'R3Refresh.xlsx');
      if (!doc) return { found: false };
      window.__confirms = 0; window.confirm = () => { window.__confirms++; return false; };
      await S.closeDoc(doc.key);
      const stillOpen = S.docs().some(d => d.key === doc.key);
      window.confirm = () => false;
      const oc = window.confirm; window.confirm = () => true;
      if (stillOpen) await S.closeDoc(doc.key);
      window.confirm = oc;
      await sleep(400);
      // 按同一文件身份重开，页面应该能找回
      await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'R3Refresh'), 'R3Refresh.xlsx', { name: 'R3Refresh.xlsx', stamp: { mtime: 1700000000000, size: 7000 } });
      await sleep(1400);
      return { found: true, confirms: window.__confirms, stillOpen,
        pagesAfterReopen: S.pages().map(p => p.title) };
    """))
    return {"before": pre, "afterReload": post, "close": close}


if __name__ == "__main__":
    run(PROBES)
