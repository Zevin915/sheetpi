#!/usr/bin/env python3
"""QA2 独立复核 · 修4（会话恢复点只跳过放不下的那一个）。

与开发方 probe_fix_qa.py Fix1 不同的角度：
  A) 大文档是“当前标签”且脏 → 刷新后到底恢复了哪些标签（真的刷新，不只看 IndexedDB 内容）
  B) 大文档是“后台标签” → 刷新后哪些回来
  C) 大文档当前 + 一个小脏标签 → 提示里的“其余 N 个”是否与事实一致
  D) 直接调用 saveSession 的纯逻辑：skippedKeys / skipped / 上限 50 / active 优先
  E) 真开 55 个标签，检查“会话最多恢复 50 个标签”的数量上限提示仍然正确
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_fix4.py
"""
import json
import sys
import time

sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js  # noqa: E402

PREP = r"""
const files = await import('/src/files.ts');
const closeAll = async () => { const oc = window.confirm; window.confirm = () => true; try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = oc; } await sleep(400); };
const small = async (name, dirty) => {
  await S.loadSnapshot(mk({ 0: { 0: C(name) } }, name), name + '.xlsx', null); await sleep(1500);
  if (dirty) { api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('dirty-' + name); await sleep(700); }
};
const bigDoc = async (name, cells) => {
  const b = mk({ 0: { 0: C(name) } }, name); b.__stats = { cells, rows: Math.ceil(cells / 28), cols: 28 };
  await S.loadSnapshot(b, name + '.xlsx', null); await sleep(1300);
  api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('big-dirty'); await sleep(700);
};
const sessionNow = async () => ((await files.loadSession())?.docs ?? []).map(d => ({ name: d.name, dirty: !!d.dirty, cells: Number(d.snapshot?.__stats?.cells ?? 0) }));
const toastNow = () => document.querySelector('.toast')?.textContent ?? null;
const toastWatch = async (ms) => {
  const seen = [];
  const end = Date.now() + ms;
  while (Date.now() < end) { await sleep(250); const t = toastNow(); if (t && !seen.includes(t)) seen.push(t); }
  return seen;
};
const activeTab = () => document.querySelector('.doc-tab.active .doc-tab-name')?.textContent?.trim() ?? null;
"""


def reload_and_read(send, ev, min_docs=1, timeout=40):
    """刷新页面，等 __SHEETX__ 就绪、会话恢复完，返回刷新后的标签状态。"""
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
        return {"error": "刷新后页面未就绪"}
    # 会话恢复是异步的：等到标签数稳定且 >= min_docs
    last = None
    for _ in range(30):
        time.sleep(0.5)
        try:
            docs = ev("JSON.stringify(window.__SHEETX__.docs().map(d => ({ name: d.name, dirty: d.dirty })))")
            cur = json.loads(docs) if isinstance(docs, str) else docs
        except Exception:
            continue
        if cur and len(cur) >= min_docs and cur == last:
            break
        last = cur
    time.sleep(0.8)
    out = ev(r"""JSON.stringify({
      docs: window.__SHEETX__.docs().map(d => ({ name: d.name, dirty: d.dirty })),
      active: document.querySelector('.doc-tab.active .doc-tab-name')?.textContent?.trim() ?? null,
      toast: document.querySelector('.toast')?.textContent ?? null,
    })""")
    return json.loads(out) if isinstance(out, str) else out


@probe("F4A_active_big_reload")
def _(send, ev):
    pre = ev(js(PREP + r"""
// 先等上一条 probe 留下的会话写入稳定
await sleep(2200);
await closeAll();
await small('A1', true);
await small('A2', true);
await bigDoc('BigActive', 550000);
const toasts = await toastWatch(4500);
return { docs: S.docs().map(d => ({ name: d.name, dirty: d.dirty })),
  session: await sessionNow(), toasts };
"""))
    post = reload_and_read(send, ev, min_docs=2)
    return {"before": pre, "afterReload": post}


@probe("F4B_bg_big_reload")
def _(send, ev):
    pre = ev(js(PREP + r"""
await sleep(2200);
await closeAll();
await bigDoc('BigBack', 550000);
await small('B1', true);
const toasts = await toastWatch(4500);
return { docs: S.docs().map(d => ({ name: d.name, dirty: d.dirty })),
  session: await sessionNow(), toasts };
"""))
    post = reload_and_read(send, ev, min_docs=2)
    return {"before": pre, "afterReload": post}


@probe("F4C_active_big_toast_counts")
def _(send, ev):
    pre = ev(js(PREP + r"""
await sleep(2200);
await closeAll();
await bigDoc('BigSolo', 550000);
await small('TinyDirty', true);
const toasts = await toastWatch(4500);
const session = await sessionNow();
const docs = S.docs().map(d => ({ name: d.name, dirty: d.dirty }));
const toast = (toasts.find(t => /快照过大|其余/.test(t)) ?? toasts[0] ?? null);
// 提示里的“其余 N 个”应当等于会话里实际保存的标签数
const m = /其余 (\d+) 个/.exec(toast ?? '');
return { docs, session, toast, claimedSaved: m ? Number(m[1]) : null, actualSaved: session.length,
  bigInSession: session.some(s => s.name === 'BigSolo.xlsx') };
"""))
    post = reload_and_read(send, ev, min_docs=2)
    return {"before": pre, "afterReload": post}


@probe("F4D_pure_saveSession")
def _():
    return r"""
const files = await import('/src/files.ts');
const smallSnap = (n) => ({ sheets: { s1: { id: 's1', name: 'S', cellData: { 0: { 0: { v: n } } } } }, __stats: { cells: 1, rows: 1, cols: 1 } });
const bigSnap = { sheets: { s1: { id: 's1', name: 'S', cellData: { 0: { 0: { v: 'b' } } } } }, __stats: { cells: 550000, rows: 20000, cols: 28 } };
const docs = [
  { name: 'P0.xlsx', key: 'k0', snapshot: smallSnap('0'), dirty: false },
  { name: 'PBig.xlsx', key: 'kBig', snapshot: bigSnap, dirty: true },
  { name: 'P2.xlsx', key: 'k2', snapshot: smallSnap('2'), dirty: true },
  { name: 'P3.xlsx', key: 'k3', snapshot: smallSnap('3'), dirty: false },
];
// 1) active 是小标签：大标签只跳过自己
const r1 = await files.saveSession(docs, 'P3.xlsx');
const kept1 = (await files.loadSession())?.docs?.map(d => d.name) ?? [];
// 2) active 就是大标签：skipped=true，但仍然保存其余标签
const r2 = await files.saveSession(docs, 'PBig.xlsx');
const kept2 = (await files.loadSession())?.docs?.map(d => d.name) ?? [];
// 3) 数量上限：60 个全小标签，active 放在最后一个
const many = Array.from({ length: 60 }, (_, i) => ({ name: 'M' + String(i).padStart(2, '0') + '.xlsx', key: 'm' + i, snapshot: smallSnap(String(i)), dirty: i % 7 === 0 }));
const r3 = await files.saveSession(many, 'M59.xlsx');
const kept3 = (await files.loadSession())?.docs?.map(d => d.name) ?? [];
// 4) 只有一个大标签：一个都放不下，返回 skipped
const r4 = await files.saveSession([{ name: 'OnlyBig.xlsx', key: 'ob', snapshot: bigSnap, dirty: true }], 'OnlyBig.xlsx');
return { r1, kept1, r2, kept2, r3: { ...r3, keptCount: kept3.length, activeKept: kept3.includes('M59.xlsx'), firstKept: kept3[0] }, r4 };
"""


@probe("F4E_ui_count_limit")
def _(send, ev):
    out = ev(js(PREP + r"""
await sleep(2200);
await closeAll();
for (let i = 0; i < 55; i++) {
  const name = 'N' + String(i).padStart(2, '0');
  const s = mk({ 0: { 0: C(i) } }, name, { rows: 30 });
  await S.loadSnapshot(s, name + '.xlsx', null);
  await sleep(150);
}
const toasts = await toastWatch(4500);
const docs = S.docs().map(d => d.name);
const session = await sessionNow();
return { docCount: docs.length, active: activeTab(), lastDoc: docs[docs.length - 1],
  sessionCount: session.length, sessionNames: session.map(s => s.name),
  activeInSession: session.some(s => s.name === activeTab()), toasts };
"""))
    return {"ui": out}


if __name__ == "__main__":
    run(PROBES)
