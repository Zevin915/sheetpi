import base64, os, sys, time
sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js
B64 = base64.b64encode(open("/Users/hz/project/xlsx/sheetx/audit-tools/.work/qa/exports/sheets39.xlsx","rb").read()).decode()
@probe("I39")
def _(send, ev):
    ev(js("""
const raw = atob(%s);
const arr = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
const conv = await import('/src/convert.ts');
const snap = await conv.xlsxToSnapshot(arr.buffer);
window.__stats39 = snap.__stats;
window.__writes = [];
window.__fileState = { lastModified: 1000, size: 100 };
const handle = { name: 'Sheets39.xlsx',
  getFile: async () => ({ lastModified: window.__fileState.lastModified, size: window.__fileState.size }),
  createWritable: async () => ({ write: async (b) => { window.__writes.push(b.byteLength ?? 0); window.__fileState.lastModified += 1000; }, close: async () => {} }) };
await S.loadSnapshot(snap, 'Sheets39.xlsx', { name: 'Sheets39.xlsx', handle });
await sleep(1800);
api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('自动保存测试');
await sleep(1200);
return true;
""" % __import__('json').dumps(B64)))
    before = ev("JSON.stringify({ stats: window.__stats39, notice: document.querySelector('.large-file-notice')?.textContent?.slice(0, 120) ?? null, dirty: window.__SHEETX__.docs().slice(-1)[0].dirty, writes: window.__writes.length })")
    time.sleep(17)
    after = ev("JSON.stringify({ writes: window.__writes.length, dirty: window.__SHEETX__.docs().slice(-1)[0].dirty, status: document.querySelector('.status')?.textContent })")
    return {"before": before, "afterAutoSaveWait": after}
if __name__ == "__main__":
    run(PROBES)
