import os, sys, time, json
sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js
@probe("SB2")
def _(send, ev):
    return ev(js(r"""
const files = await import('/src/files.ts');
// 先建立干净会话
await S.loadSnapshot(mk({ 0: { 0: C('a') } }, 'SmallA'), 'SmallA.xlsx', null); await sleep(500);
await S.loadSnapshot(mk({ 0: { 0: C('c') } }, 'SmallC'), 'SmallC.xlsx', null); await sleep(500);
await sleep(2600);
const cleanSess = await files.loadSession();
// 大文档（55 万格，低于 100 万大文档阈值）：打开后等过加载窗口再编辑 → 脏；再切到别的标签
const big = mk({ 0: { 0: C('big') } }, 'BigDirty'); big.__stats = { cells: 550000, rows: 20000, cols: 28 };
await S.loadSnapshot(big, 'BigDirty.xlsx', null); await sleep(1500);
api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('dirty');
await sleep(800);
const bigDoc = S.docs().slice(-1)[0];
await S.loadSnapshot(mk({ 0: { 0: C('d') } }, 'SmallD'), 'SmallD.xlsx', null); await sleep(1500);
const dirtyState = S.docs().map(d => ({ name: d.name, dirty: d.dirty }));
await sleep(2800);
const dirtySess = await files.loadSession();
return {
  cleanNames: (cleanSess?.docs ?? []).map(d => d.name),
  bigDirty: bigDoc.dirty,
  dirtyState,
  dirtyNames: (dirtySess?.docs ?? []).map(d => d.name), dirtyCount: dirtySess?.docs?.length ?? null,
  toast: document.querySelector('.toast')?.textContent ?? null,
};
"""))
if __name__ == "__main__":
    run(PROBES)
