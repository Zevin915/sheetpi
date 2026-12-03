#!/usr/bin/env python3
"""查找替换 + 查找选项 探针（2026-11-25 feat/find 分支）。

覆盖：查找弹窗打开/命中口径/「下一个」定位；替换一处（值/类型/样式，⌘Z 一次恢复）；
全部替换（确认框、N 处全换、一次撤销全恢复、取消不执行）；区分大小写 / 整个单元格 /
通配符三个选项；公式单元格替换后仍是公式；范围=所有工作簿的多文档替换与撤销；
替换后快照往返数据还在；刷新后选项保持；浅色/深色主题截图与文字对比度。

用法：SHEETPI_URL=http://localhost:5191/ 主仓库 .venv 的 python3 search_probe.py
探针体只 return；浏览器一律经静音 harness.py 启动，不碰语音功能。
"""
import base64
import time
from pathlib import Path

from harness import URL, PROBES, _ready, js, probe, run

SHOT_DIR = Path(__file__).resolve().parent.parent / "evidence" / "screenshots" / "search"


# ---------- 浏览器内的公共小工具（每次求值时注入） ----------
HELPERS = r'''
async function openFind() {
  const btn = document.querySelector('.fb-btn[title^="查找"]');
  if (!btn) throw new Error('找不到查找按钮');
  btn.click();
  await sleep(350);
  const modal = document.querySelector('.search-modal');
  if (!modal) throw new Error('查找弹窗未打开');
  return modal;
}
async function typeInput(sel, text) {
  const inp = document.querySelector(sel);
  if (!inp) throw new Error('输入框不存在: ' + sel);
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  set.call(inp, text);
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(200);
  return inp;
}
async function modalButton(text) {
  const b = [...document.querySelectorAll('.search-modal button')].find(x => x.textContent.trim() === text);
  if (!b) throw new Error('弹窗里没有按钮: ' + text);
  return b;
}
async function selectScope(val) {
  const sel = document.querySelector('.search-modal .search-opts select');
  const set = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
  set.call(sel, val);
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(200);
}
async function toggleCheckbox(labelText) {
  const label = [...document.querySelectorAll('.search-modal label')].find(l => l.textContent.includes(labelText));
  if (!label) throw new Error('没有选项: ' + labelText);
  const inp = label.querySelector('input');
  // 合成点击偶尔会被 label 的激活行为吃掉/翻两次：点击后校验真的翻转了，没翻转就重试
  for (let i = 0; i < 3; i++) {
    const before = inp.checked;
    label.click();
    await sleep(300);
    if (inp.checked !== before) return inp.checked;
  }
  throw new Error('选项点击未生效: ' + labelText);
}
function activeCell() {
  const rg = api.getActiveWorkbook().getActiveSheet().getSelection().getActiveRange();
  return { row: rg.getRow(), col: rg.getColumn() };
}
function cellAt(row, col) {
  const sh = api.getActiveWorkbook().getActiveSheet();
  const cd = sh.getRange(row, col).getCellData();
  return cd ? { v: cd.v, f: cd.f, s: cd.s } : null;
}
function valueAt(row, col) {
  return api.getActiveWorkbook().getActiveSheet().getRange(row, col).getValues()[0][0];
}
function withConfirm(ret) {
  window.__confirmMsgs = [];
  const orig = window.confirm;
  window.confirm = (m) => { window.__confirmMsgs.push(String(m)); return ret; };
  return () => { window.confirm = orig; };
}
'''


@probe("find_open_and_next")
def _():
    return HELPERS + r'''
    await load({
      0: { 0: C("apple pie"), 1: C("banana") },
      1: { 0: C("APPLE JUICE"), 1: C("grape") },
      2: { 0: C("pineapple") },
    }, "find1");
    await openFind();
    await typeInput('.search-modal .search-input', 'apple');
    // 未查找时替换按钮不可点
    const replaceDisabledBefore = (await modalButton('全部替换')).disabled;
    // 「下一个」：收集命中并定位第一处（默认口径：不区分大小写 + 包含即命中，3 处）
    (await modalButton('下一个')).click();
    await sleep(1000);
    const nav = document.querySelector('.search-nav');
    const count = nav ? nav.querySelector('.search-nav-count').textContent.trim() : null;
    const navQuery = nav ? nav.querySelector('.search-nav-query').textContent.trim() : null;
    const first = activeCell();
    // 再点一次「下一个」→ 第二处
    [...nav.querySelectorAll('button')].find(b => b.textContent === '下一个').click();
    await sleep(1000);
    const second = activeCell();
    // 重开弹窗看「查找全部」的计数口径与按钮状态
    await openFind();
    (await modalButton('查找全部')).click();
    await sleep(600);
    const meta = document.querySelector('.search-modal .search-meta').textContent.trim();
    const replaceDisabledWithResults = (await modalButton('全部替换')).disabled;
    return {
      navCount: count, navQuery, first, second, meta,
      replaceDisabledBefore, replaceDisabledWithResults,
    };
    '''


@probe("replace_one_undo")
def _():
    return HELPERS + r'''
    const styles = { s1: { bg: { rgb: '#ffd700' } } };
    await load({ 0: { 0: C("hello", { s: "s1" }), 1: C("world") }, 1: { 0: C("say hello") } }, "repl1", { styles });
    await openFind();
    await typeInput('.search-modal .search-input', 'hello');
    (await modalButton('下一个')).click();
    await sleep(1000);
    // 重开弹窗（关键词还在），输入替换文本，替换当前这一处
    await openFind();
    await typeInput('.search-modal .search-replace-row .search-input', 'goodbye');
    (await modalButton('替换')).click();
    await sleep(1500);
    const after = cellAt(0, 0);
    const afterVal = valueAt(0, 0);
    // ⌘Z 一次：值、类型、样式都恢复
    await api.undo();
    await sleep(900);
    const restored = cellAt(0, 0);
    const restoredVal = valueAt(0, 0);
    return {
      after: { cell: after, value: afterVal },
      restored: { cell: restored, value: restoredVal },
      valueChanged: afterVal === 'goodbye',
      typeIsString: typeof afterVal === 'string',
      styleKept: !!(after && after.s === 's1'),
      undoRestoredValue: restoredVal === 'hello',
      undoRestoredStyle: !!(restored && restored.s === 's1'),
    };
    '''


@probe("replace_all_undo_and_cancel")
def _():
    return HELPERS + r'''
    await load({
      0: { 0: C("aaa"), 1: C("none") },
      1: { 0: C("aba") },
      2: { 0: C("ccc") },
    }, "replall");
    await openFind();
    await typeInput('.search-modal .search-input', 'a');
    (await modalButton('查找全部')).click();
    await sleep(600);
    const metaBefore = document.querySelector('.search-modal .search-meta').textContent.trim();
    await typeInput('.search-modal .search-replace-row .search-input', 'b');
    // 取消：什么都不动
    let restoreConfirm = withConfirm(false);
    (await modalButton('全部替换')).click();
    await sleep(1000);
    const afterCancel = [valueAt(0, 0), valueAt(1, 0), valueAt(2, 0)];
    restoreConfirm();
    // 确认：全部替换（「a」在 aaa/aba 中共 5 处）
    restoreConfirm = withConfirm(true);
    (await modalButton('全部替换')).click();
    await sleep(2000);
    const afterAll = [valueAt(0, 0), valueAt(1, 0), valueAt(2, 0)];
    const okMsgs = [...window.__confirmMsgs];
    restoreConfirm();
    // ⌘Z 一次全部恢复
    await api.undo();
    await sleep(1000);
    const afterUndo = [valueAt(0, 0), valueAt(1, 0), valueAt(2, 0)];
    return {
      metaBefore,
      afterCancel, afterAll, afterUndo,
      confirmShown: okMsgs.length === 1,
      confirmText: okMsgs[0] ?? null,
      confirmHasScope: (okMsgs[0] ?? '').includes('当前工作簿'),
      // 命中口径按单元格计：aaa、aba 共 2 个单元格（单元格内所有出现都替换）
      confirmHasCount: (okMsgs[0] ?? '').includes('2 处'),
      confirmUndoNoteSameDoc: (okMsgs[0] ?? '').includes('完成后可 ⌘Z 一次整体撤销'),
      cancelNoChange: JSON.stringify(afterCancel) === JSON.stringify(['aaa', 'aba', 'ccc']),
      allReplaced: JSON.stringify(afterAll) === JSON.stringify(['bbb', 'bbb', 'ccc']),
      oneUndoRestores: JSON.stringify(afterUndo) === JSON.stringify(['aaa', 'aba', 'ccc']),
    };
    '''


@probe("option_case_sensitive")
def _():
    return HELPERS + r'''
    await load({ 0: { 0: C("Apple"), 1: C("apple") }, 1: { 0: C("APPLE") } }, "optcase");
    await openFind();
    await typeInput('.search-modal .search-input', 'apple');
    (await modalButton('查找全部')).click();
    await sleep(600);
    const defaultCount = document.querySelector('.search-modal .search-meta').textContent.trim();
    await toggleCheckbox('区分大小写');
    (await modalButton('查找全部')).click();
    await sleep(600);
    const caseCount = document.querySelector('.search-modal .search-meta').textContent.trim();
    await toggleCheckbox('区分大小写');   // 恢复默认，避免污染 localStorage 与后续探针
    await sleep(300);
    return {
      defaultCount, caseCount,
      defaultIs3: defaultCount.includes('3'), caseIs1: caseCount.includes('1'),
    };
    '''


@probe("option_whole_cell")
def _():
    return HELPERS + r'''
    await load({ 0: { 0: C("abc"), 1: C("abcd") }, 1: { 0: C("xabc") }, 2: { 0: C("ABC") } }, "optwhole");
    await openFind();
    await typeInput('.search-modal .search-input', 'abc');
    (await modalButton('查找全部')).click();
    await sleep(600);
    const defaultCount = document.querySelector('.search-modal .search-meta').textContent.trim();
    await toggleCheckbox('整个单元格匹配');
    (await modalButton('查找全部')).click();
    await sleep(600);
    const wholeCount = document.querySelector('.search-modal .search-meta').textContent.trim();
    await toggleCheckbox('整个单元格匹配');
    await sleep(300);
    return {
      defaultCount, wholeCount,
      defaultIs4: defaultCount.includes('4'), wholeIs2: wholeCount.includes('2'),
    };
    '''


@probe("option_wildcard")
def _():
    return HELPERS + r'''
    await load({ 0: { 0: C("abc"), 1: C("a c") }, 1: { 0: C("axxxc") }, 2: { 0: C("a*c") } }, "optwild");
    await openFind();
    // 关闭通配符：* 是普通字符，只有 "a*c" 命中
    await typeInput('.search-modal .search-input', 'a*c');
    (await modalButton('查找全部')).click();
    await sleep(600);
    const starOffCount = document.querySelector('.search-modal .search-meta').textContent.trim();
    await toggleCheckbox('通配符');
    (await modalButton('查找全部')).click();
    await sleep(600);
    // 开启：abc / a c / axxxc / a*c 都命中
    const starOnCount = document.querySelector('.search-modal .search-meta').textContent.trim();
    // ? 关闭时也是普通字符：没有任何单元格含 "a?c"
    await toggleCheckbox('通配符');   // 关闭
    await typeInput('.search-modal .search-input', 'a?c');
    (await modalButton('查找全部')).click();
    await sleep(600);
    const qOffCount = document.querySelector('.search-modal .search-meta').textContent.trim();
    await toggleCheckbox('通配符');   // 开启
    (await modalButton('查找全部')).click();
    await sleep(600);
    // 开启：a?c 命中 abc / a c / a*c（axxxc 两个字符不算）
    const qOnCount = document.querySelector('.search-modal .search-meta').textContent.trim();
    await toggleCheckbox('通配符');   // 恢复默认
    await sleep(300);
    return {
      starOffCount, starOnCount, qOffCount, qOnCount,
      starOffOnlyLiteral: starOffCount.includes('1'),
      starOnAll4: starOnCount.includes('4'),
      qOffZero: qOffCount.includes('尚未查找'),
      qOnIs3: qOnCount.includes('3'),
    };
    '''


@probe("formula_replace")
def _():
    return HELPERS + r'''
    await load({ 0: { 0: C({ f: "=SUM(10,20)" }), 1: C(30) } }, "formula1");
    await openFind();
    await toggleCheckbox('同时搜索公式文本');
    await typeInput('.search-modal .search-input', '10');
    (await modalButton('查找全部')).click();
    await sleep(600);
    const meta = document.querySelector('.search-modal .search-meta').textContent.trim();
    await typeInput('.search-modal .search-replace-row .search-input', '99');
    (await modalButton('替换')).click();
    await sleep(1500);
    const cd = cellAt(0, 0);
    const val = valueAt(0, 0);
    await toggleCheckbox('同时搜索公式文本');   // 恢复默认
    await sleep(300);
    return {
      meta,
      f: cd ? cd.f : null,
      value: val,
      stillFormula: !!(cd && typeof cd.f === 'string' && cd.f.startsWith('=')),
      fReplaced: !!(cd && cd.f === '=SUM(99,20)'),
      recomputed: val === 119,
    };
    '''


@probe("multidoc_replace_undo")
def _():
    # 联动撤销只在「替换后一直停在替换时的文档」时提供：本探针从替换到撤销不切换文档
    return HELPERS + r'''
    await load({ 0: { 0: C("old-alpha"), 1: C("keep1") } }, "md1");
    const d1 = lastDoc();
    await load({ 0: { 0: C("old-beta"), 1: C("keep2") } }, "md2");
    const d2 = lastDoc();
    await S.switchDoc(d1.key);
    await sleep(1000);
    const dirtyBefore = S.docs().filter(d => d.name.startsWith('md')).map(d => ({ name: d.name, dirty: d.dirty }));
    await openFind();
    await selectScope('all');
    await typeInput('.search-modal .search-input', 'old-');
    (await modalButton('查找全部')).click();
    await sleep(800);
    const meta = document.querySelector('.search-modal .search-meta').textContent.trim();
    await typeInput('.search-modal .search-replace-row .search-input', 'NEW');
    const restoreConfirm = withConfirm(true);
    (await modalButton('全部替换')).click();
    await sleep(2500);
    restoreConfirm();
    const confirmMsg = window.__confirmMsgs[0] ?? '';
    const a1 = valueAt(0, 0);
    const dirtyAfterReplace = S.docs().filter(d => d.name.startsWith('md')).map(d => ({ name: d.name, dirty: d.dirty }));
    // 不切换文档，一次撤销：md1 走 Univer 撤销，md2 的快照改动由联动恢复（wasDirty=false 回到未保存前状态）
    await api.undo();
    await sleep(1500);
    const a2 = valueAt(0, 0);
    const dirtyAfterUndo = S.docs().filter(d => d.name.startsWith('md')).map(d => ({ name: d.name, dirty: d.dirty }));
    await S.switchDoc(d2.key);
    await sleep(1000);
    const b2 = valueAt(0, 0);
    const b2keep = valueAt(0, 1);
    const dirtyOf = (list, name) => (list.find(x => x.name === name) ?? {}).dirty;
    return {
      meta, confirmMsg,
      confirmLinkNote: confirmMsg.includes('切换工作簿后撤销不再联动'),
      confirmLinkLimited: confirmMsg.includes('停在本工作簿'),
      dirtyBefore, dirtyAfterReplace, dirtyAfterUndo,
      md1Replaced: a1 === 'NEWalpha',
      bothDirtyAfterReplace: dirtyAfterReplace.length === 2 && dirtyAfterReplace.every(x => x.dirty),
      md1Restored: a2 === 'old-alpha',
      md2Restored: b2 === 'old-beta',
      md2KeepIntact: b2keep === 'keep2',
      md2DirtyRestoredToClean: dirtyOf(dirtyAfterUndo, 'md2.xlsx') === false,
      allPass: a1 === 'NEWalpha' && a2 === 'old-alpha' && b2 === 'old-beta' && b2keep === 'keep2'
        && dirtyOf(dirtyAfterUndo, 'md2.xlsx') === false,
    };
    '''


@probe("multidoc_keep_intact")
def _():
    return HELPERS + r'''
    // 复核上一探针撤销后 keep 列没有误伤
    const docs = S.docs();
    const md = docs.find(d => d.name.startsWith('md'));
    if (!md) return { skip: true };
    await S.switchDoc(md.key);
    await sleep(1000);
    const keep = valueAt(0, 1);
    const main = valueAt(0, 0);
    return { doc: md.name, main, keep, keepIntact: typeof keep === 'string' && keep.startsWith('keep') };
    '''


@probe("multidoc_switch_roundtrip")
def _():
    # 证明后台文档的替换是真生效：切过去读活单元格、再改一格、来回切、存快照重载、自动备份恢复，每步读数据
    return HELPERS + r'''
    await load({ 0: { 0: C("old-1"), 1: C("keep-a") } }, "rA");
    const dA = lastDoc();
    await load({ 0: { 0: C("old-2"), 1: C("keep-b") } }, "rB");
    const dB = lastDoc();
    await S.switchDoc(dA.key);
    await sleep(1000);
    await openFind();
    await selectScope('all');
    await typeInput('.search-modal .search-input', 'old-');
    (await modalButton('查找全部')).click();
    await sleep(800);
    await typeInput('.search-modal .search-replace-row .search-input', 'NEW');
    const restoreConfirm = withConfirm(true);
    (await modalButton('全部替换')).click();
    await sleep(2500);
    restoreConfirm();
    const confirmMsg = window.__confirmMsgs[0] ?? '';
    // 1) A（活动）活单元格已替换
    const aLive = valueAt(0, 0);
    // 2) 切到 B：活单元格是替换后的值（证明改过的快照在切换加载时被真正用上）
    await S.switchDoc(dB.key);
    await sleep(1000);
    const bLiveAfterSwitch = valueAt(0, 0);
    // 3) 在 B 里改一个别的格子（活引擎写入）
    api.getActiveWorkbook().getActiveSheet().getRange(0, 2).setValueForCell("manual-edit");
    await sleep(600);
    const bManual = valueAt(0, 2);
    // 4) 切回 A 再切到 B：替换值和后来的修改都在
    await S.switchDoc(dA.key);
    await sleep(1000);
    await S.switchDoc(dB.key);
    await sleep(1000);
    const bLiveRoundtrip = valueAt(0, 0);
    const bManualRoundtrip = valueAt(0, 2);
    // 5) getSnapshot 存盘再重新加载：都在
    const snap = await S.getSnapshot();
    const sheets = Array.isArray(snap.sheets) ? snap.sheets : Object.values(snap.sheets);
    const cd = sheets[0].cellData;
    const snapA1 = cd['0'] && cd['0']['0'] ? (typeof cd['0']['0'].v === 'string' ? cd['0']['0'].v : null) : null;
    const snapC1 = cd['0'] && cd['0']['2'] ? (typeof cd['0']['2'].v === 'string' ? cd['0']['2'].v : null) : null;
    await S.loadSnapshot(snap, 'rb-reload.xlsx', null);
    await sleep(1500);
    const reloadA1 = valueAt(0, 0);
    const reloadC1 = valueAt(0, 2);
    // 6) 自动备份路径：切回 B（自动保存只备份活动且脏的文档），清掉旧备份，等 15s 周期的自动保存，再从备份恢复
    await S.switchDoc(dB.key);
    await sleep(1000);
    await S.clearBackup();
    let backupSnap = null;
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      try {
        const bk = await S.getBackup();
        const bs = bk && bk.snapshot ? (Array.isArray(bk.snapshot.sheets) ? bk.snapshot.sheets : Object.values(bk.snapshot.sheets)) : null;
        const bcd = bs && bs[0] && bs[0].cellData;
        const v = bcd && bcd['0'] && bcd['0']['0'] ? bcd['0']['0'].v : null;
        if (v === 'NEW2') { backupSnap = bk.snapshot; break; }
      } catch (e) { /* 备份还没写出来，继续等 */ }
    }
    let backupRestored = null;
    if (backupSnap) {
      await S.loadSnapshot(backupSnap, 'rb-backup.xlsx', null);
      await sleep(1500);
      backupRestored = valueAt(0, 0);
    }
    return {
      confirmMsg,
      aLive, bLiveAfterSwitch, bManual, bLiveRoundtrip, bManualRoundtrip,
      snapA1, snapC1, reloadA1, reloadC1, backupRestored,
      aReplaced: aLive === 'NEW1',
      bReplacedLive: bLiveAfterSwitch === 'NEW2',
      manualEditKept: bManual === 'manual-edit' && bManualRoundtrip === 'manual-edit',
      roundtripKept: bLiveRoundtrip === 'NEW2',
      snapshotKept: snapA1 === 'NEW2' && snapC1 === 'manual-edit',
      reloadKept: reloadA1 === 'NEW2' && reloadC1 === 'manual-edit',
      backupKept: backupRestored === 'NEW2',
    };
    '''


@probe("replace_all_cap")
def _():
    # 命中达到 2000 上限：确认框与完成提示都要写明，且只替换前 2000 处
    return HELPERS + r'''
    const cells = {};
    for (let r = 0; r < 2050; r++) cells[r] = { 0: C("hit-" + r) };
    await load(cells, "capdoc");
    await openFind();
    await typeInput('.search-modal .search-input', 'hit-');
    (await modalButton('查找全部')).click();
    await sleep(1500);
    const metaBefore = document.querySelector('.search-modal .search-meta').textContent.trim();
    await typeInput('.search-modal .search-replace-row .search-input', 'HIT-');
    const restoreConfirm = withConfirm(true);
    (await modalButton('全部替换')).click();
    // 轮询等完成提示（2000 处逐格写回需要一点时间；toast 停留 2.5s）
    let toastText = null;
    for (let i = 0; i < 75; i++) {
      await sleep(400);
      const t = (document.querySelector('.toast') ?? {}).textContent ?? '';
      if (t.includes('已替换') && t.includes('上限')) { toastText = t; break; }
      if (t.includes('已替换')) { toastText = t; break; }
    }
    restoreConfirm();
    const confirmMsg = window.__confirmMsgs[0] ?? '';
    await sleep(800);
    const replacedNearEnd = valueAt(1999, 0);
    const beyondCap = valueAt(2004, 0);
    const metaAfter = document.querySelector('.search-modal .search-meta')?.textContent.trim();
    return {
      metaBefore, confirmMsg, toastText,
      metaCapped: metaBefore.includes('2000'),
      confirmCapNote: confirmMsg.includes('命中已达 2000 条上限，可能还有没替换到的，可以再执行一次'),
      toastCapNote: !!(toastText && toastText.includes('命中已达 2000 条上限')),
      replacedNearEnd, beyondCap,
      capRespected: replacedNearEnd === 'HIT-1999' && beyondCap === 'hit-2004',
      metaAfter,
    };
    '''


@probe("snapshot_roundtrip")
def _():
    return HELPERS + r'''
    await load({ 0: { 0: C("persistent-value"), 1: C(42) } }, "roundtrip");
    await openFind();
    await typeInput('.search-modal .search-input', 'persistent');
    (await modalButton('查找全部')).click();
    await sleep(600);
    await typeInput('.search-modal .search-replace-row .search-input', 'saved-value');
    const restoreConfirm = withConfirm(true);
    (await modalButton('全部替换')).click();
    await sleep(2500);
    restoreConfirm();
    const uiValue = valueAt(0, 0);
    // 不只看界面：拿快照检查 cellData，再整本重新加载
    const snap = await S.getSnapshot();
    const sheets = Array.isArray(snap.sheets) ? snap.sheets : Object.values(snap.sheets);
    const cd = sheets[0].cellData['0']['0'];
    const snapValue = cd && (typeof cd.v === 'string' ? cd.v : (cd.v && cd.v.text));
    await S.loadSnapshot(snap, 'roundtrip-reloaded.xlsx', null);
    await sleep(1500);
    const reloaded = valueAt(0, 0);
    return {
      snapValue, uiValue, reloaded,
      // 「persistent-value」里把 persistent 换成 saved-value → saved-value-value
      inSnapshot: snapValue === 'saved-value-value',
      dataSurvivesReload: reloaded === 'saved-value-value',
    };
    '''


@probe("opts_persist_reload")
def _(send, ev):
    # 打开「区分大小写」和「通配符」（会写入 sheetpi.search.opts.v1），整页刷新后验证保持
    ev(js(HELPERS + r'''
      await load({ 0: { 0: C("abc") } }, "optpersist");
      await openFind();
      await toggleCheckbox('区分大小写');
      await toggleCheckbox('通配符');
      return { stored: localStorage.getItem('sheetpi.search.opts.v1') };
    '''))
    send("Page.navigate", {"url": URL})
    deadline = time.time() + 40
    ready = False
    while time.time() < deadline:
        time.sleep(0.6)
        try:
            if ev(_ready("true")):
                ready = True
                break
        except Exception:
            pass
    if not ready:
        return {"error": "reload 后页面未就绪"}
    time.sleep(1.5)
    out = ev(js(HELPERS + r'''
      await openFind();
      const on = (label) => {
        const l = [...document.querySelectorAll('.search-modal label')].find(x => x.textContent.includes(label));
        return l ? l.querySelector('input').checked : null;
      };
      return {
        stored: localStorage.getItem('sheetpi.search.opts.v1'),
        caseChecked: on('区分大小写'),
        wildcardChecked: on('通配符'),
        wholeChecked: on('整个单元格匹配'),
      };
    '''))
    # 还原默认选项（直接改 localStorage，绕开应用状态）
    ev("(() => { try { localStorage.setItem('sheetpi.search.opts.v1', '{}'); } catch (e) {} return true; })()")
    return out


CONTRAST_JS = r'''
function __lum(c) { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126*f(c[0]) + 0.7152*f(c[1]) + 0.0722*f(c[2]); }
function __parseCol(s) { const m = s.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/); return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null; }
function __bgOf(el) {
  let n = el;
  while (n && n !== document.documentElement) {
    const c = __parseCol(getComputedStyle(n).backgroundColor);
    if (c && c[3] > 0.85) return c;
    n = n.parentElement;
  }
  return __parseCol(getComputedStyle(document.body).backgroundColor) || [255, 255, 255, 1];
}
function __ratio(a, b) { const l1 = __lum(a), l2 = __lum(b); const hi = Math.max(l1, l2), lo = Math.min(l1, l2); return (hi + 0.05) / (lo + 0.05); }
const __items = [];
for (const el of document.querySelectorAll('.search-modal, .search-modal *')) {
  const hasText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
  if (!hasText) continue;
  const cs = getComputedStyle(el);
  if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < 1) continue;
  const fg = __parseCol(cs.color);
  if (!fg) continue;
  __items.push({ el: String(el.className || el.tagName).slice(0, 40), text: el.textContent.trim().slice(0, 10), ratio: Math.round(__ratio(fg, __bgOf(el)) * 100) / 100 });
}
const __min = __items.length ? Math.min(...__items.map(x => x.ratio)) : null;
return { theme: document.documentElement.dataset.theme || 'light', items: __items, min: __min, pass: __min !== null && __min >= 4.5 };
'''


@probe("theme_screenshots_and_contrast")
def _(send, ev):
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    results = {}
    shots = {}
    for theme in ("light", "dark"):
        ev("(() => { try { localStorage.setItem('sheetpi.ui', JSON.stringify({...JSON.parse(localStorage.getItem('sheetpi.ui')||'{}'), theme:'%s'})); } catch (e) {} return true; })()" % theme)
        send("Page.navigate", {"url": URL})
        deadline = time.time() + 40
        ready = False
        while time.time() < deadline:
            time.sleep(0.6)
            try:
                if ev(_ready("true")):
                    ready = True
                    break
            except Exception:
                pass
        if not ready:
            results[theme] = {"error": "页面未就绪"}
            continue
        time.sleep(1.5)
        results[theme] = ev(js(HELPERS + r'''
          await load({
            0: { 0: C("apple pie"), 1: C("banana") },
            1: { 0: C("APRICOT") },
          }, "shotdoc");
          await openFind();
          await typeInput('.search-modal .search-input', 'ap');
          (await modalButton('查找全部')).click();
          await sleep(800);
        ''' + CONTRAST_JS))
        data = send("Page.captureScreenshot", {"format": "png"})
        path = SHOT_DIR / f"search_{theme}.png"
        path.write_bytes(base64.b64decode(data["data"]))
        shots[theme] = str(path)
    return {"shots": shots, "contrast": results}


if __name__ == "__main__":
    run(PROBES)
