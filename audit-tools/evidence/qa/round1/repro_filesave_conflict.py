import os, sys, time, json
sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js
def cmd_s(send):
    send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "s", "code": "KeyS", "modifiers": 4, "windowsVirtualKeyCode": 83})
    send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "s", "code": "KeyS", "modifiers": 4, "windowsVirtualKeyCode": 83})
    time.sleep(1.2)
@probe("FS1")
def _(send, ev):
    ev(js(r"""
window.__writes = [];
window.__fileState = { lastModified: 1000, size: 100 };
const handle = {
  name: 'FakeSave.xlsx',
  getFile: async () => ({ lastModified: window.__fileState.lastModified, size: window.__fileState.size }),
  createWritable: async () => ({ write: async (b) => { window.__writes.push(b.byteLength ?? b.length ?? 0); window.__fileState.lastModified += 1000; }, close: async () => {} }),
};
window.__handle = handle;
const snap = mk({ 0: { 0: C('旧') } }, 'FakeSave');
await S.loadSnapshot(snap, 'FakeSave.xlsx', { name: 'FakeSave.xlsx', handle });
await sleep(1500);
return { writes: window.__writes.length, state: window.__fileState };
"""))
    # 第一次保存：正常写入
    cmd_s(send)
    out = {}
    out["firstSave"] = ev("JSON.stringify({ writes: window.__writes.length, state: window.__fileState, dirty: window.__SHEETX__.docs().slice(-1)[0].dirty, status: document.querySelector('.status')?.textContent })")
    # 模拟外部修改：改 mtime/size；再改一格并保存，确认取消覆盖
    ev(js(r"""
window.__fileState.lastModified += 5000;
window.__fileState.size += 50;
const sh = api.getActiveWorkbook().getActiveSheet();
sh.getRange('B2').setValue('新改动');
await sleep(600);
window.__writes.length = 0;
window.__confirmMsg = null;
window.confirm = (m) => { window.__confirmMsg = String(m).slice(0, 120); return false; };
return true;
"""))
    cmd_s(send)
    out["conflictCancel"] = ev("JSON.stringify({ writes: window.__writes.length, confirmMsg: window.__confirmMsg, dirty: window.__SHEETX__.docs().slice(-1)[0].dirty, status: document.querySelector('.status')?.textContent, toast: document.querySelector('.toast')?.textContent ?? null })")
    # 再按一次保存并确认覆盖
    ev("window.confirm = (m) => { window.__confirmMsg = String(m).slice(0, 120); return true; }; window.__writes.length = 0; true")
    cmd_s(send)
    out["conflictOverwrite"] = ev("JSON.stringify({ writes: window.__writes.length, confirmMsg: window.__confirmMsg, dirty: window.__SHEETX__.docs().slice(-1)[0].dirty, status: document.querySelector('.status')?.textContent, toast: document.querySelector('.toast')?.textContent ?? null })")
    # 恢复 window.confirm 默认（无 stub 的对话框会阻塞，恢复为 false 更安全）
    ev("window.confirm = () => false; true")
    return out
if __name__ == "__main__":
    run(PROBES)
