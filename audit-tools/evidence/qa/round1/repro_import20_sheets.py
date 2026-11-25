import base64, os, sys, time
sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js
B64 = base64.b64encode(open("/Users/hz/project/xlsx/sheetx/audit-tools/.work/qa/exports/sheets20.xlsx","rb").read()).decode()
@probe("I20")
def _(send, ev):
    return ev(js("""
const raw = atob(%s);
const arr = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
const conv = await import('/src/convert.ts');
const snap = await conv.xlsxToSnapshot(arr.buffer);
const stats = snap.__stats;
await S.loadSnapshot(snap, 'sheets20.xlsx', null); await sleep(1500);
const noticeEl = document.querySelector('.large-file-notice');
const notice = noticeEl ? noticeEl.textContent.slice(0, 200) : null;
// 编辑一格 → 脏；再开一个小标签 → 会话保存
api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('改');
await sleep(600);
const files = await import('/src/files.ts');
await S.loadSnapshot(mk({ 0: { 0: C('x') } }, 'Tiny2'), 'Tiny2.xlsx', null); await sleep(1200);
await sleep(2800);
const sess = await files.loadSession();
return { stats, sheets: Object.values(snap.sheets).length, notice, sessNames: (sess?.docs ?? []).map(d => d.name), toast: document.querySelector('.toast')?.textContent ?? null };
""" % __import__('json').dumps(B64)))
if __name__ == "__main__":
    run(PROBES)
