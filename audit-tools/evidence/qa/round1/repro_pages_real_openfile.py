import os, sys
sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js
@probe("RO1")
def _(send, ev):
    return ev(js(r"""
const conv = await import('/src/convert.ts');
const files = await import('/src/files.ts');
const snap = mk({ 0: { 0: C('v') } }, 'RealOpen');
const buf = await conv.snapshotToXlsx(snap);
window.showOpenFilePicker = async () => [{ kind: 'file', name: 'RealOpen.xlsx', getFile: async () => new File([new Uint8Array(buf)], 'RealOpen.xlsx') }];
const r1 = await files.openFile();
await S.loadSnapshot(r1.snapshot, r1.name, r1.ref);
await sleep(900);
const key1 = S.docs().slice(-1)[0].key;
const refHasHandle = !!r1.ref.handle;
await S.runTask('page-create', { title: '页面A', html: '<!doctype html><html><body>a</body></html>' });
await sleep(800);
await sleep(1500);
await S.closeDoc(S.docs().slice(-1)[0].key);
await sleep(700);
const r2 = await files.openFile();
await S.loadSnapshot(r2.snapshot, r2.name, r2.ref);
await sleep(1400);
const key2 = S.docs().slice(-1)[0].key;
return { refHasHandle, key1, key2, sameKey: key1 === key2, pages: S.pages() };
"""))
if __name__ == "__main__":
    run(PROBES)
