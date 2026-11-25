import os, sys, time
sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js
@probe("AS1")
def _(send, ev):
    ev(js(r"""
window.__writes = [];
window.__fileState = { lastModified: 1000, size: 100 };
const handle = { name: 'AutoSave.xlsx',
  getFile: async () => ({ lastModified: window.__fileState.lastModified, size: window.__fileState.size }),
  createWritable: async () => ({ write: async (b) => { window.__writes.push(b.byteLength ?? 0); window.__fileState.lastModified += 1000; }, close: async () => {} }) };
await S.loadSnapshot(mk({ 0: { 0: C('旧') } }, 'AutoSave'), 'AutoSave.xlsx', { name: 'AutoSave.xlsx', handle });
await sleep(1500);
// 确认默认自动保存开启（设置里 autoSave 默认 canWriteBack=true）；写入 localStorage 为开
try { localStorage.setItem('sheetx.autosave', '1'); } catch (e) {}
api.getActiveWorkbook().getActiveSheet().getRange('A1').setValue('autosave 改动');
await sleep(1500);
return { mode: document.querySelector('.status')?.textContent, writes: window.__writes.length };
"""))
    # 触发自动保存：设置开启后，把页面重新加载会丢状态；改为调用内部 15s 定时器——等 16 秒
    time.sleep(17)
    out = {}
    out["afterAuto"] = ev("JSON.stringify({ writes: window.__writes.length, dirty: window.__SHEETX__.docs().slice(-1)[0].dirty, status: document.querySelector('.status')?.textContent, toast: document.querySelector('.toast')?.textContent ?? null })")
    # 制造外部修改，再改一格，等自动保存：应弹确认（stub false）并停止自动保存
    ev(js(r"""
window.__fileState.lastModified += 9000; window.__fileState.size += 10;
window.__writes.length = 0;
window.__confirmMsgs = [];
window.confirm = (m) => { window.__confirmMsgs.push(String(m).slice(0, 80)); return false; };
api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('再改一格');
await sleep(800);
return true;
"""))
    time.sleep(17)
    out["conflictAuto"] = ev("JSON.stringify({ writes: window.__writes.length, confirmMsgs: window.__confirmMsgs, dirty: window.__SHEETX__.docs().slice(-1)[0].dirty, status: document.querySelector('.status')?.textContent })")
    # 再等 16 秒：自动保存应被暂停，不再弹确认
    ev("window.__confirmMsgs.length = 0; window.__writes.length = 0; true")
    time.sleep(16)
    out["afterPaused"] = ev("JSON.stringify({ writes: window.__writes.length, confirmMsgs: window.__confirmMsgs })")
    ev("window.confirm = () => false; true")
    return out
if __name__ == "__main__":
    run(PROBES)
