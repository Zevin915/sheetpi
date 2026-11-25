import base64, os, sys, time, json
sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js
def click(send, x, y):
    send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1})
    send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1})
    time.sleep(0.25)
@probe("TR2")
def _(send, ev):
    b64 = ev(js(r"""
const snap = mk({ 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('a'), 1: C(1) }, 2: { 0: C('b'), 1: C(2) } },
  'TocReimport', { extraSheets: [{ id: 's2', name: '表二' }, { id: 's3', name: '表三' }] });
await S.loadSnapshot(snap, 'TocReimport.xlsx', null); await sleep(900);
await S.runTask('toc-create', {});
await S.runTask('toc-create', {});
await sleep(600);
const conv = await import('/src/convert.ts');
const s = await S.getSnapshot();
const buf = await conv.snapshotToXlsx(s);
let binstr = ''; const bytes = new Uint8Array(buf);
for (let i = 0; i < bytes.length; i += 0x8000) binstr += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
const b64 = btoa(binstr);
const arr = new Uint8Array(b64.length ? atob(b64).length : 0);
const raw = atob(b64); for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
const imp = await conv.xlsxToSnapshot(arr.buffer);
await S.loadSnapshot(imp, 'TocReimportSaved.xlsx', null); await sleep(1200);
return b64;
"""))
    p = "/Users/hz/project/xlsx/sheetx/audit-tools/.work/qa/exports/toc_reimport.xlsx"
    open(p, "wb").write(base64.b64decode(b64))
    def toc_click(name):
        ok = ev("(() => { const wb = window.__SHEETX__.api.getActiveWorkbook(); const s = wb.getSheetByName(%s); if (!s) return false; wb.setActiveSheet(s); return true; })()" % json.dumps(name))
        time.sleep(0.8)
        r = ev("(() => { const r = document.querySelector('.univer-container').getBoundingClientRect(); return {left:r.left, top:r.top}; })()")
        click(send, r["left"] + 46 + 60 + 220 + 40, r["top"] + 24 + 24 + 12)
        time.sleep(0.9)
        return ev("(() => { const wb = window.__SHEETX__.api.getActiveWorkbook(); return { sheetFound: %s, active: wb.getActiveSheet().getSheetName(), toast: document.querySelector('.toast')?.textContent ?? null }; })()" % ("true" if ok else "false"))
    return {"sheets": ev("JSON.stringify(window.__SHEETX__.api.getActiveWorkbook().getSheets().map(s => s.getSheetName()))"), "toc1": toc_click("目录"), "toc2": toc_click("目录_1")}
if __name__ == "__main__":
    run(PROBES)
