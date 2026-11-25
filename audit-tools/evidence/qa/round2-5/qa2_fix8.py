#!/usr/bin/env python3
"""QA2 独立复核 · 修8（恢复点写入失败不再静默）。

角度：先建立一个正常的恢复点；再打开一个带“存不进 IndexedDB 的句柄”的文档（假句柄含函数，
这是 headless 里制造写入失败的既定手法），确认：
  1) 出现“刷新恢复点保存失败…”提示；
  2) 上一次的恢复点没有被半截写坏（内容仍是上一批标签）；
  3) 关掉这个文档后下一次写入成功，不再重复报失败（提示只报一次）；
  4) 正常的写入不会误报。
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_fix8.py
"""
import sys

sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run  # noqa: E402

HELPERS = r"""
const files = await import('/src/files.ts');
const toasts = [];
const watch = async (ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await sleep(250);
    const t = document.querySelector('.toast')?.textContent ?? null;
    if (t && !toasts.includes(t)) toasts.push(t);
  }
};
const sessionNames = async () => ((await files.loadSession())?.docs ?? []).map(d => d.name);
const badHandle = {
  name: 'BadSession.xlsx', kind: 'file',
  getFile: async () => ({ size: 100, lastModified: 1000 }),
  createWritable: async () => ({ write: async () => {}, close: async () => {} }),
};
"""


@probe("F8_session_failure_warns_once")
def _():
    return HELPERS + r"""
try {
// 1) 正常恢复点：一个内存文档
await S.loadSnapshot(mk({ 0: { 0: C('before') } }, 'Before'), 'Before.xlsx', null); await sleep(1500);
await watch(3200);
const sessionBefore = await sessionNames();
const toastsBefore = [...toasts];
toasts.length = 0;
// 2) 打开带不可序列化句柄的文档：恢复点写入应失败并提示
await S.loadSnapshot(mk({ 0: { 0: C('bad') } }, 'BadSession'), 'BadSession.xlsx', { name: 'BadSession.xlsx', kind: 'file', handle: badHandle });
await sleep(1500);
await watch(3800);
const failureToasts = toasts.filter(t => t.includes('恢复点保存失败'));
const sessionDuringFailure = await sessionNames();
// 3) 关闭它（干净文档，不弹确认），下一次写入应成功且不再报失败
const badKey = S.docs().find(d => d.name === 'BadSession.xlsx')?.key;
let confirms = 0; const oc = window.confirm; window.confirm = () => { confirms++; return true; };
await S.closeDoc(badKey);
window.confirm = oc;
toasts.length = 0;
await watch(3500);
const sessionAfterClose = await sessionNames();
const toastsAfterClose = [...toasts];
return {
  sessionBefore, toastsBefore,
  failureToasts, sessionDuringFailure,
  failureToastSaysMaybeLost: failureToasts.some(t => t.includes('无法恢复')),
  sessionDuringFailureIntact: JSON.stringify(sessionDuringFailure) === JSON.stringify(sessionBefore),
  confirmsOnClose: confirms,
  toastsAfterClose, sessionAfterClose,
  badGone: !sessionAfterClose.includes('BadSession.xlsx'),
  repeatedFailureToast: toastsAfterClose.some(t => t.includes('恢复点保存失败')),
};
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


if __name__ == "__main__":
    run(PROBES)
