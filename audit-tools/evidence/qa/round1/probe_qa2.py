#!/usr/bin/env python3
"""QA 验收探针 2：标签滚动（2.24）+ 会话恢复（2.25）。

运行：.venv/bin/python3 audit-tools/.work/qa/probe_qa2.py
"""
import json, os, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "probes"))
from harness import probe, PROBES, run, js  # noqa: E402


@probe("Q10_tabs_scroll")
def _():
    return r"""
const names = [];
for (let i = 1; i <= 10; i++) {
  const n = '超长测试工作簿名称第' + String(i).padStart(2, '0') + '号';
  names.push(n);
  await S.loadSnapshot(mk({ 0: { 0: C('v' + i) } }, n), n + '.xlsx', null);
  await sleep(320);
}
const docs = S.docs();
const tabsBefore = document.querySelectorAll('.doc-tab').length;
const last = docs[docs.length - 1];
await S.switchDoc(last.key); await sleep(600);
const bar = document.querySelector('.doc-tabs');
const tab = bar?.querySelector('.doc-tab.active');
const br = bar.getBoundingClientRect(), tr = tab.getBoundingClientRect();
const visibleLast = tr.left >= br.left - 1 && tr.right <= br.right + 1;
const scrollAfterLast = Math.round(bar.scrollLeft);
// 切回第一个，再切到最后：两个方向都要能滚
await S.switchDoc(docs[0].key); await sleep(600);
const firstTab = bar.querySelector('.doc-tab.active');
const fr = firstTab.getBoundingClientRect();
const visibleFirst = fr.left >= br.left - 1 && fr.right <= br.right + 1;
const scrollAfterFirst = Math.round(bar.scrollLeft);
await S.switchDoc(last.key); await sleep(600);
const visLast2 = (() => { const t = bar.querySelector('.doc-tab.active').getBoundingClientRect(); return t.left >= br.left - 1 && t.right <= br.right + 1; })();
return {
  docCount: docs.length, tabCount: tabsBefore, activeName: last.name,
  visibleLast, scrollAfterLast, visibleFirst, scrollAfterFirst, visibleLastAgain: visLast2,
  barScrollWidth: bar.scrollWidth, barClientWidth: bar.clientWidth,
};
"""


@probe("Q11_session_restore")
def _(send, ev):
    setup = r"""
const files = await import('/src/files.ts');
const names = [];
for (let i = 1; i <= 7; i++) {
  const n = '会话恢复测试' + i;
  names.push(n);
  await S.loadSnapshot(mk({ 0: { 0: C('v' + i) } }, n), n + '.xlsx', null);
  await sleep(400);
}
await sleep(2600);            // 等 persistSession 的 1200ms 防抖 + 写入
const sess = await files.loadSession();
const beforeDocs = S.docs().map(d => d.name);
// 再开一个“大文档”（只标 __stats，不真的造 100 万格）
const big = mk({ 0: { 0: C('big') } }, '超大文档');
big.__stats = { cells: 2000000, rows: 50000, cols: 40 };
await S.loadSnapshot(big, '超大文档.xlsx', null);
await sleep(600);
await sleep(2600);
const sess2 = await files.loadSession();
return { beforeTabCount: beforeDocs.length, sessionCount: sess?.docs?.length ?? null, sessionNames: (sess?.docs ?? []).map(d => d.name), session2Count: sess2?.docs?.length ?? null, session2Names: (sess2?.docs ?? []).map(d => d.name), docsNow: S.docs().map(d => d.name) };
"""
    try:
        before = ev(js(setup))
    except Exception as e:
        before = {"SETUP_ERROR": str(e)[:800]}
    # 记录 reload 前的会话内容后刷新；刷新后 __qaBeforeReload 会被清掉
    ev("location.reload()")
    deadline = time.time() + 60
    ready = False
    while time.time() < deadline:
        time.sleep(1.0)
        try:
            if ev("typeof window.__SHEETX__ === 'object' && !!window.__SHEETX__.api && window.__SHEETX__.docs().length > 0"):
                ready = True
                break
        except Exception:
            continue
    time.sleep(3.0)  # 会话恢复是异步的（loadSession 在 init 后）
    after = None
    for _ in range(10):
        try:
            after = json.loads(ev("JSON.stringify({ docs: window.__SHEETX__.docs().map(d => d.name), tabs: [...document.querySelectorAll('.doc-tab')].map(t => t.textContent.trim()) })"))
            if after and after.get("docs"):
                break
        except Exception:
            pass
        time.sleep(1.0)
    return {"reloaded": ready, "before": before, "after": after}


if __name__ == "__main__":
    run(PROBES)
