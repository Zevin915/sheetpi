#!/usr/bin/env python3
"""多标签状态隔离 + 撤销 / 重做边界探针（2026-11-30）。

为什么要单独一个：probe_round1 的 P3a/P3b 测了“关闭脏标签要确认”，但没系统测：
  - 两个工作簿标签之间，选区 / 滚动位置 / 内容 / 撤销栈是不是各自独立（串台是经典 bug）
  - 撤销到底再 ⌘Z、重做到底再 ⌘⇧Z，页面不该崩、状态不该错乱、按钮该正确置灰
  - 撤销按钮 / 重做按钮的 disabled 状态和实际栈一致（点了没反应的按钮是最直观的“粗糙”）

做什么（不调模型、不出声）：
  T1  两个标签 A / B：A 改 3 格、选区放 A 的 D5、滚到第 50 行；切到 B 改 1 格；切回 A：
      内容 / 选区 / 滚动位置都还是 A 自己的；撤销栈是 A 自己的（⌘Z 撤掉的是 A 的第 3 格，不是 B 的）
  T2  B 的撤销栈不受 A 影响：切到 B ⌘Z 撤的是 B 的那一格
  T3  撤销到底：连按 5 次 ⌘Z 只有 3 次有效；撤销按钮 disabled；再按不改内容、不崩
  T4  重做到底：连按 5 次 ⌘⇧Z 只有 3 次有效；重做按钮 disabled；再按不改内容、不崩
  T5  撤销后新写入会清空重做栈（标准行为）：⌘Z 一次 → 写新格 → ⌘⇧Z 不该把刚才撤销的找回来
  T6  新建标签的撤销栈是空的（不继承上一个标签的）

运行（dev server 已启动）：
    .venv/bin/python3 audit-tools/probes/tabs_undo_probe.py
退出码：有 fail 就 1。
"""
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import WORK, dispose, launch_chrome  # noqa: E402

OUT = WORK / "out" / "tabs_undo_probe"

BODY = r"""
const S = window.__SHEETPI__; const api = S.api; const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const errors = []; const origErr = console.error.bind(console);
console.error = (...a) => { errors.push(String(a.map((x) => (x && x.stack) || x).join(' ')).slice(0, 300)); origErr(...a); };
window.addEventListener('error', (e) => errors.push('onerror: ' + String(e.message || e)));
window.addEventListener('unhandledrejection', (e) => errors.push('unhandled: ' + String((e.reason && e.reason.message) || e.reason)));
const out = { T: [], errors };
const mk = (name) => ({ id: 'p' + Math.random().toString(36).slice(2, 8), name, sheetOrder: ['s1'], sheets: { s1: { id: 's1', name: 'Sheet1', rowCount: 400, columnCount: 26, cellData: {} } }, styles: {} });
const sh = () => api.getActiveWorkbook().getActiveSheet();
const set = (addr, v) => sh().getRange(addr).setValue(v);
const get = (addr) => { const c = sh().getRange(addr); return c.getValue?.(); };
const sel = () => { try { return sh().getSelection()?.getActiveRange?.()?.getA1Notation?.() ?? null; } catch { return null; } };
const scroll = () => { try { const vp = api.getActiveWorkbook().getActiveSheet()?.getScrollState?.(); return vp ? { x: vp.scrollX ?? vp.x ?? null, y: vp.scrollY ?? vp.y ?? null } : null; } catch { return null; } };
const undoBtn = () => document.querySelector('button[aria-label="撤销"]'); const redoBtn = () => document.querySelector('button[aria-label="重做"]');
const btns = () => ({ undoDisabled: undoBtn()?.disabled ?? null, redoDisabled: redoBtn()?.disabled ?? null });
const docName = () => [...document.querySelectorAll('.doc-tab')].find((t) => t.classList.contains('active') || t.getAttribute('aria-selected') === 'true')?.textContent?.trim() ?? null;
const rec = (name, data, pass) => out.T.push({ name, ...data, pass });

// ---- 开 A、B 两个标签 ----
await S.loadSnapshot(mk('A.xlsx'), 'A.xlsx', null); await sleep(900);
await S.loadSnapshot(mk('B.xlsx'), 'B.xlsx', null); await sleep(900);
const docs0 = S.docs().map((d) => d.name);
// 切到 A（第一个标签）
const keyOf = (n) => S.docs().find((d) => d.name === n)?.key;
S.switchDoc(keyOf('A.xlsx')); await sleep(800);
const inA = docName();
set('A1', 'a1'); await sleep(150); set('A2', 'a2'); await sleep(150); set('A3', 'a3'); await sleep(250);
sh().setActiveRange(sh().getRange('D5')); await sleep(200);
try { S.setScroll?.(0, 50); } catch { /* 调试钩子没有就不测滚动 */ }
await sleep(300);
const aState1 = { a1: get('A1'), a2: get('A2'), a3: get('A3'), sel: sel(), scroll: scroll(), btns: btns() };
// 切到 B
S.switchDoc(keyOf('B.xlsx')); await sleep(800);
const inB = docName();
const bSeesA = { a1: get('A1'), a2: get('A2'), a3: get('A3') };
set('A1', 'b1'); await sleep(300);
const bState = { a1: get('A1'), btns: btns(), sel: sel() };
// 切回 A
S.switchDoc(keyOf('A.xlsx')); await sleep(800);
const aState2 = { a1: get('A1'), a2: get('A2'), a3: get('A3'), sel: sel(), scroll: scroll(), btns: btns() };
rec('T1 切回 A：内容 / 选区 / 撤销栈各自独立', { docs: docs0, inA, inB, aState1, bSeesA, bState, aState2 },
  docs0.length >= 2 && aState2.a1 === 'a1' && aState2.a2 === 'a2' && aState2.a3 === 'a3' && bSeesA.a1 !== 'a1' && bState.a1 === 'b1'
  && aState2.sel === aState1.sel && aState2.btns.undoDisabled === false);
// ⌘Z 在 A：撤掉的是 A 的 a3（不是 B 的 b1）
api.undo(); await sleep(400);
const afterUndo = { a3: get('A3'), a2: get('A2') };
rec('T2 A 里 ⌘Z 撤的是 A 自己的最后一格', { afterUndo }, afterUndo.a3 == null && afterUndo.a2 === 'a2');
api.redo(); await sleep(400);
rec('T2b ⌘⇧Z 找回', { a3: get('A3') }, get('A3') === 'a3');

// ---- T3 撤销到底 ----
for (let i = 0; i < 5; i++) { api.undo(); await sleep(300); }
const t3 = { a1: get('A1'), a2: get('A2'), a3: get('A3'), btns: btns() };
api.undo(); await sleep(300); const t3b = { a1: get('A1'), btns: btns() };
rec('T3 撤销到底：3 次有效、按钮置灰、再按无害', { t3, t3b }, t3.a1 == null && t3.a2 == null && t3.a3 == null && t3.btns.undoDisabled === true && t3b.a1 == null);
// ---- T4 重做到底 ----
for (let i = 0; i < 5; i++) { api.redo(); await sleep(300); }
const t4 = { a1: get('A1'), a2: get('A2'), a3: get('A3'), btns: btns() };
api.redo(); await sleep(300); const t4b = { a3: get('A3'), btns: btns() };
rec('T4 重做到底：3 次有效、按钮置灰、再按无害', { t4, t4b }, t4.a1 === 'a1' && t4.a2 === 'a2' && t4.a3 === 'a3' && t4.btns.redoDisabled === true && t4b.btns.redoDisabled === true);
// ---- T5 撤销后新写入清空重做栈 ----
api.undo(); await sleep(300);                       // a3 没了
const t5a = { a3: get('A3'), btns: btns() };
set('Z9', 'new'); await sleep(300);                 // 新写入
api.redo(); await sleep(300);                       // 不该把 a3 找回来
const t5b = { a3: get('A3'), z9: get('Z9'), btns: btns() };
rec('T5 撤销后新写入 → 重做栈清空', { t5a, t5b }, t5a.a3 == null && t5a.btns.redoDisabled === false && t5b.a3 == null && t5b.z9 === 'new');
// ---- T6 新建标签撤销栈为空 ----
S.loadSnapshot(mk('C.xlsx'), 'C.xlsx', null); await sleep(900);
const t6 = { btns: btns() };
api.undo(); await sleep(300);
rec('T6 新标签的撤销栈是空的', { t6 }, t6.btns.undoDisabled === true);
out.errors = errors.slice(0, 10); out.errorCount = errors.length;
return out;
"""


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    chrome, sess = launch_chrome("tabs-undo", window_size="1280,800")
    try:
        if not sess.open_app():
            print("页面未就绪"); sys.exit(2)
        res = sess.ev("(async () => {\n" + BODY + "\n})()")
    finally:
        dispose(sess)
    if not isinstance(res, dict):
        print("探针主体没返回结果：", str(res)[:300]); sys.exit(2)
    (OUT / "results.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    fails = [t for t in res["T"] if not t.get("pass")]
    print(f"多标签 + 撤销边界：{len(res['T']) - len(fails)}/{len(res['T'])} 通过；console.error {res.get('errorCount', 0)}")
    for t in res["T"]:
        print(("  ✓ " if t.get("pass") else "  ✗ ") + t["name"] + ("" if t.get("pass") else "  " + json.dumps({k: v for k, v in t.items() if k not in ("name", "pass")}, ensure_ascii=False)[:400]))
        if "-v" in sys.argv and t.get("pass"):
            print("      " + json.dumps({k: v for k, v in t.items() if k not in ("name", "pass")}, ensure_ascii=False)[:300])
    for e in res.get("errors", [])[:5]:
        print("   err:", e[:200])
    sys.exit(1 if fails or res.get("errorCount") else 0)


if __name__ == "__main__":
    main()
