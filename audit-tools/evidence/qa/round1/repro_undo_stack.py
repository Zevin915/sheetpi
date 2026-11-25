import os, sys, time
sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run, js
def cmd_z(send):
    send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "z", "code": "KeyZ", "modifiers": 4, "windowsVirtualKeyCode": 90})
    send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "z", "code": "KeyZ", "modifiers": 4, "windowsVirtualKeyCode": 90})
    time.sleep(1.0)
@probe("US1")
def _(send, ev):
    ev(js(r"""
const cells = { 0: { 0: C('1,000') }, 1: { 0: C('2,000') }, 2: { 0: C('3,000') }, 3: { 0: C('4,000') } };
const sh = await load(cells, 'UndoStack');
sh.setActiveRange(sh.getRange(0, 0, 4, 1)); await sleep(500);
S.textToNumbers(); await sleep(700);                       // 第 1 组
sh.setActiveRange(sh.getRange(0, 0, 4, 1)); await sleep(300);
await S.runTask('conditional-format', { action: 'highRed' }); await sleep(800);   // 第 2 组
sh.getRange('B1').setValue('普通编辑'); await sleep(500);    // 第 3 步
return true;
"""))
    state = lambda: ev("""JSON.stringify((() => { const S=window.__SHEETX__; const sh=S.api.getActiveWorkbook().getActiveSheet();
      const numeric = sh.getRange(0,0,4,1).getValues().filter(r=>{const v=r[0]&&typeof r[0]==='object'?r[0].v:r[0]; return typeof v==='number';}).length;
      const bgs = [0,1,2,3].map(r => String(sh.getRange(r,0).getBackground?.() ?? ''));
      return { numeric, A1: sh.getRange('A1').getDisplayValue(), B1: sh.getRange('B1').getDisplayValue(), bgs }; })())""")
    out = {"initial": state()}
    cmd_z(send); out["undo1"] = state()
    cmd_z(send); out["undo2"] = state()
    cmd_z(send); out["undo3"] = state()
    return out
if __name__ == "__main__":
    run(PROBES)
