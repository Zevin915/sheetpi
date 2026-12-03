#!/usr/bin/env python3
"""修复轮验收探针 · QA 复核发现的问题（QA 第一轮的 4 个问题、真实模型测试时发现的“连续建图不重叠”、
QA 第二轮、第三轮发现的 3 个“多弹确认”）。

运行（在 sheetpi 目录下；需要 dev server 已启动；不调用模型、不出声）：
    .venv/bin/python3 audit-tools/probe_fix_qa.py            # 全部 11 个
    .venv/bin/python3 audit-tools/probes/probe_fix_qa.py Fix1_session_partial_save   # 只跑指定探针

对应关系（编号见 audit-tools/README.md 的“修复验收”）：
    Fix1             修4 会话恢复点：一个标签快照过大时，只跳过它自己，其余标签照常保存
    Fix2–Fix5、Fix7、Fix8  修5 页面找回：句柄/拖入打开的文件、另存为之后的文件，标签 key 每次都会变，
                     页面要按“文件身份”找回（Fix7 另存为走工具栏按钮；Fix8 桌面端文件换了目录后重开）
    Fix6             修7 连续建图不重叠
    修3（多表小文件被误判大文件）、修6（多张目录表重新导入）是纯逻辑，在 audit-tools/node/verify_fixes.ts
    和 scripts/test-regressions.ts 里检查。
    Fix9             修9 只改了页面的标签，连续两次页面操作后关闭也不弹确认（页面之外还有修改时才弹）
    Fix10            修10 只改了页面、快照被内存回收之后关闭，不弹确认
    Fix11            修11 只改了页面、刷新（会话恢复）之后关闭，不弹确认；包括先被内存回收再关闭（会刷新页面，排在最后）
    修8 恢复点写入失败时要提示（Fix2 里顺带检查）

说明：
- Fix2 用 audit-tools/fixtures/identity-roundtrip.xlsx（mk-identity-fixture.ts 生成）走真实的
  “解析 → 改单元格 → 保存（写回句柄）→ 关闭 → 重新打开”流程，验证保存后页面身份跟着换、重开还能找回。
- 文件句柄用假的 showOpenFilePicker 模拟（headless 里没有真实文件选择器），读写的字节放在内存里。
  假句柄带函数，存不进 IndexedDB，所以它之后的会话恢复点保存会失败——Fix1（看会话内容）必须排在最前面，
  在干净环境里跑；真实浏览器的文件句柄是可以存进 IndexedDB 的。
- 结果写入 audit-tools/.work/out/probe_fix_qa/results.json。
"""
import base64
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import ROOT, probe, PROBES, run, js  # noqa: E402

FIXTURE = ROOT / "fixtures" / "identity-roundtrip.xlsx"


def fixture_b64():
    """样例文件不存在时先重新生成（只依赖项目里的 exceljs）。"""
    if not FIXTURE.exists():
        subprocess.run(["pnpm", "tsx", "audit-tools/node/mk-identity-fixture.ts"], cwd=ROOT.parent, check=True,
                       capture_output=True, text=True)
    return base64.b64encode(FIXTURE.read_bytes()).decode("ascii")


# 在 IndexedDB 里直接看页面身份索引：每条身份对应哪些页面
IDENTITY_ROWS = r"""
const identityRows = async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('sheetpi-pages'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  try {
    return await new Promise((res, rej) => {
      const q = db.transaction('pagesByIdentity', 'readonly').objectStore('pagesByIdentity').getAll();
      q.onsuccess = () => res(q.result.map((r) => ({ identity: r.identity, titles: (r.pages ?? []).map((p) => p.title) })));
      q.onerror = () => rej(q.error);
    });
  } finally { db.close(); }
};
"""

# 内存里的可写文件句柄：createWritable 写出的字节就是下一次 getFile 读到的内容（lastModified 也会变）
FAKE_HANDLE = r"""
const state = { bytes: Uint8Array.from(atob(__FIXTURE_B64__), (ch) => ch.charCodeAt(0)), lastModified: 1700000000000 };
const mkHandle = (name) => ({
  name, kind: 'file',
  getFile: async () => new File([state.bytes], name, { lastModified: state.lastModified }),
  createWritable: async () => {
    const chunks = [];
    return {
      write: async (b) => { chunks.push(new Uint8Array(b)); },
      close: async () => {
        const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let off = 0;
        for (const c of chunks) { out.set(c, off); off += c.length; }
        state.bytes = out; state.lastModified += 60000;
      },
    };
  },
});
"""


@probe("Fix1_session_partial_save")
def _():
    return r"""
const files = await import('/src/files.ts');
await S.loadSnapshot(mk({ 0: { 0: C('a') } }, 'SmallA'), 'SmallA.xlsx', null); await sleep(500);
await S.loadSnapshot(mk({ 0: { 0: C('c') } }, 'SmallC'), 'SmallC.xlsx', null); await sleep(500);
await sleep(2600);
// 大文档（55 万格）：编辑后是脏的；它的快照放不进恢复点，只能跳过它自己
const big = mk({ 0: { 0: C('big') } }, 'BigDirty'); big.__stats = { cells: 550000, rows: 20000, cols: 28 };
await S.loadSnapshot(big, 'BigDirty.xlsx', null); await sleep(1500);
api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('dirty');
await sleep(800);
await S.loadSnapshot(mk({ 0: { 0: C('d') } }, 'SmallD'), 'SmallD.xlsx', null); await sleep(1500);
const dirtyState = S.docs().map(d => ({ name: d.name, dirty: d.dirty }));
// 等恢复点写入（多等一会儿，并轮询到会话里出现最后一个标签为止），再等提示渲染出来
let names = [];
for (let i = 0; i < 20; i++) { await sleep(700); names = ((await files.loadSession())?.docs ?? []).map(d => d.name); if (names.includes('SmallD.xlsx')) break; }
let toast = null;
for (let i = 0; i < 6; i++) { await sleep(400); toast = document.querySelector('.toast')?.textContent ?? null; if (toast) break; }
const small = ['SmallA.xlsx', 'SmallC.xlsx', 'SmallD.xlsx'];
return {
  dirtyState,
  sessionNames: names,
  smallDirtyAllSaved: small.every(n => names.includes(n)),
  bigSkippedOnly: !names.includes('BigDirty.xlsx'),
  toast,
};
"""


@probe("Fix2_pages_survive_save_reopen")
def _(send, ev):
    return ev(r"""(async () => { const __FIXTURE_B64__ = %s; const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const S = window.__SHEETPI__, api = S.api;
%s
%s
try {
const conv = await import('/src/convert.ts');
const files = await import('/src/files.ts');
const sizeBefore = state.bytes.length;
window.showOpenFilePicker = async () => [mkHandle('Identity.xlsx')];
const r1 = await files.openFile();
await S.loadSnapshot(r1.snapshot, r1.name, r1.ref);
// 顺带检查：这是第一个带“存不进 IndexedDB 的句柄”的文档，恢复点写入会失败——应用要提示，不能静默
let sessionSaveFailToast = null;
for (let i = 0; i < 20; i++) { await sleep(400); sessionSaveFailToast = document.querySelector('.toast')?.textContent ?? null; if (sessionSaveFailToast && sessionSaveFailToast.includes('恢复点保存失败')) break; }
const key1 = S.docs().slice(-1)[0].key;
const sheetNames1 = Object.keys(r1.snapshot.sheets);
await S.runTask('page-create', { title: '保存前建的页面', html: '<!doctype html><html><body>x</body></html>' });
await sleep(800); await sleep(1500);
const rowsBeforeSave = await identityRows();
// 改一个已有的数值、再输入一个公式：公式格的结果会跟着变，保存后的 xlsx 与原文件不同
const sh = api.getActiveWorkbook().getActiveSheet();
sh.getRange('B2').setValue(345.25);
sh.getRange('B20').setValue('=SUM(B2:B5)');
await sleep(900);
await S.runTask('save'); await sleep(1500);
const sizeAfter = state.bytes.length;
const rowsAfterSave = await identityRows();
const savedParsed = await conv.xlsxToSnapshot(state.bytes.buffer.slice(state.bytes.byteOffset, state.bytes.byteOffset + state.bytes.byteLength));
const savedNames = Object.keys(savedParsed.sheets);
let confirms = 0; const origConfirm = window.confirm; window.confirm = () => { confirms++; return true; };
await S.closeDoc(S.docs().slice(-1)[0].key);
window.confirm = origConfirm;
await sleep(700);
window.showOpenFilePicker = async () => [mkHandle('Identity.xlsx')];
const r2 = await files.openFile();
await S.loadSnapshot(r2.snapshot, r2.name, r2.ref); await sleep(1600);
const key2 = S.docs().slice(-1)[0].key;
const pagesAfterReopen = S.pages().map((p) => p.title);
const sh2 = api.getActiveWorkbook().getActiveSheet();
return {
  sizeBefore, sizeAfter, sizeChanged: sizeAfter !== sizeBefore, confirmsOnClose: confirms,
  sessionSaveFailToast,
  pagesAfterReopen, sheetNames1, savedNames,
  valueAfterReopen: String(sh2.getRange('B2').getValue()), formulaAfterReopen: String(sh2.getRange('B20').getFormula()),
  identityRowsBeforeSave: rowsBeforeSave.length, identityRowsAfterSave: rowsAfterSave.length,
  identityRowTitlesAfterSave: rowsAfterSave.map((r) => r.titles),
  key1, key2, sameKey: key1 === key2,
};
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
})()""" % (repr(fixture_b64()), IDENTITY_ROWS, FAKE_HANDLE))


@probe("Fix3_pages_same_name_no_mix")
def _():
    return r"""
const conv = await import('/src/convert.ts');
const files = await import('/src/files.ts');
// 同名、内容不同的两份文件：第二份不能认领第一份的页面
const a = new Uint8Array(await conv.snapshotToXlsx(mk({ 0: { 0: C('AAA') } }, 'Same')));
const b = new Uint8Array(await conv.snapshotToXlsx(mk({ 0: { 0: C('BBB') }, 1: { 0: C(999) }, 2: { 0: C('extra') } }, 'Same')));
const mkHandle = (bytes, name) => ({ name, kind: 'file', getFile: async () => new File([bytes], name, { lastModified: 2000 }) });
window.showOpenFilePicker = async () => [mkHandle(a, 'SameName.xlsx')];
const r1 = await files.openFile();
await S.loadSnapshot(r1.snapshot, r1.name, r1.ref); await sleep(900);
await S.runTask('page-create', { title: 'A 的页面', html: '<!doctype html><html><body>a</body></html>' });
await sleep(800); await sleep(1500);
let confirms = 0; const oc = window.confirm; window.confirm = () => { confirms++; return true; };
await S.closeDoc(S.docs().slice(-1)[0].key);
window.confirm = oc;
await sleep(700);
window.showOpenFilePicker = async () => [mkHandle(b, 'SameName.xlsx')];
const r2 = await files.openFile();
await S.loadSnapshot(r2.snapshot, r2.name, r2.ref); await sleep(1500);
const otherFilePages = S.pages().map(p => p.title);
// 对照：重新打开第一份文件本身，页面要回来
window.showOpenFilePicker = async () => [mkHandle(a, 'SameName.xlsx')];
const r3 = await files.openFile();
await S.loadSnapshot(r3.snapshot, r3.name, r3.ref); await sleep(1500);
const sameFileAgainPages = S.pages().map(p => p.title);
return { sizeA: a.length, sizeB: b.length, confirmsOnClose: confirms, pagesSeenByOtherFileWithSameName: otherFilePages, pagesSeenWhenReopeningFirstFile: sameFileAgainPages };
"""


@probe("Fix4_no_identity_close_confirms")
def _():
    return r"""
// 读不到文件大小/时间的句柄：页面无法保证找回，关闭时必须弹确认，不能静默丢
const badHandle = { name: 'NoId.xlsx', kind: 'file', getFile: async () => { throw new Error('denied'); } };
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'NoId'), 'NoId.xlsx', { name: 'NoId.xlsx', handle: badHandle });
await sleep(900);
const doc = S.docs().slice(-1)[0];
await S.runTask('page-create', { title: '找不回的页面', html: '<!doctype html><html><body>x</body></html>' });
await sleep(800); await sleep(1500);
let confirms = 0; const oc = window.confirm; window.confirm = () => { confirms++; return false; };
await S.closeDoc(doc.key);
window.confirm = oc;
return { confirms, stillOpen: S.docs().some(d => d.key === doc.key), pagesStillThere: S.pages().map(p => p.title) };
"""


@probe("Fix5_pages_reopen_path_doc")
def _():
    return r"""
// 对照组：带 path 的文档（桌面端）标签 key 稳定，重开同一个路径时页面要回来
const ref = { name: 'PathDoc.xlsx', path: '/tmp/PathDoc.xlsx' };
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'PathDoc'), 'PathDoc.xlsx', ref);
await sleep(900);
const key1 = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '路径文档的页面', html: '<!doctype html><html><body>p</body></html>' });
await sleep(600); await sleep(1500);
await S.closeDoc(S.docs().slice(-1)[0].key);
await sleep(700);
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'PathDoc'), 'PathDoc.xlsx', { name: 'PathDoc.xlsx', path: '/tmp/PathDoc.xlsx' });
await sleep(1400);
const key2 = S.docs().slice(-1)[0].key;
return { key1, key2, sameKey: key1 === key2, pagesAfterReopen: S.pages().map(p => p.title) };
"""


@probe("Fix6_chart_no_overlap")
def _():
    return r"""
// 把图表锚点换算成像素矩形（独立于应用里的占位计算），两两不相交才算不重叠
const rectOf = (sheet, c) => {
  const a = c.anchor || {};
  let x = 0, y = 0;
  for (let i = 0; i < Number(a.col ?? 0); i++) x += Number(sheet.getColumnWidth(i));
  for (let i = 0; i < Number(a.row ?? 0); i++) y += Number(sheet.getRowHeight(i));
  return { title: c.title, sheetId: c.sheetId ?? '', col: Number(a.col ?? 0), row: Number(a.row ?? 0), x, y, x2: x + Number(a.width ?? 0), y2: y + Number(a.height ?? 0) };
};
const overlaps = (list) => {
  const out = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (a.x < b.x2 && b.x < a.x2 && a.y < b.y2 && b.y < a.y2) out.push(`${a.title} × ${b.title}`);
  }
  return out;
};
const data = { 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) } };
const twoSheets = (name) => {
  const s = mk(data, name, { sid: 's1', sheetName: '一' });
  s.sheetOrder = ['s1', 's2'];
  s.sheets.s2 = { id: 's2', name: '二', rowCount: 100, columnCount: 26, cellData: data, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } };
  return s;
};
const onSheet = (snap, sid) => (snap.__charts ?? []).filter(c => !c.sheetId || c.sheetId === sid);
// AI 路径：同一张表连建 3 张
await S.loadSnapshot(twoSheets('ChartsAI'), 'ChartsAI.xlsx', null); await sleep(900);
let wb = api.getActiveWorkbook(); let sh = wb.getSheetByName('一');
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(300);
for (const t of ['图一', '图二', '图三']) { await S.runTask('chart-create', { range: 'A1:B3', kind: 'bar', title: t }); await sleep(250); }
await sleep(500);
let snap = await S.getSnapshot();
const ai = onSheet(snap, 's1').map(c => rectOf(sh, c));
const firstAnchor = ai.length ? { col: ai[0].col, row: ai[0].row } : null;
// 另一张表上建图：不该被第一张表的图表挤走（锚点应是数据区右侧的起始位置）
await S.runTask('chart-create', { sheet: '二', range: 'A1:B3', kind: 'bar', title: '二表图' }); await sleep(500);
snap = await S.getSnapshot();
const sh2 = wb.getSheetByName('二');
const other = onSheet(snap, 's2').map(c => rectOf(sh2, c));
// 工具栏路径：同一张表连建 3 张
await S.loadSnapshot(twoSheets('ChartsUI'), 'ChartsUI.xlsx', null); await sleep(900);
wb = api.getActiveWorkbook(); sh = wb.getSheetByName('一');
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(300);
for (let i = 0; i < 3; i++) {
  [...document.querySelectorAll('button')].find(b => (b.title || '').startsWith('插入图表'))?.click();
  await sleep(500);
  [...document.querySelectorAll('.chart-modal .modal-actions button')].find(b => b.classList.contains('primary'))?.click();
  await sleep(700);
}
await sleep(500);
snap = await S.getSnapshot();
const ui = onSheet(snap, 's1').map(c => rectOf(sh, c));
return {
  aiCharts: ai, aiOverlaps: overlaps(ai),
  chartOnOtherSheet: other,
  otherSheetAtBasePosition: other.length === 1 && !!firstAnchor && other[0].col === firstAnchor.col && other[0].row === firstAnchor.row,
  uiCharts: ui, uiOverlaps: overlaps(ui),
};
"""


@probe("Fix7_pages_survive_save_as")
def _(send, ev):
    return ev(r"""(async () => { const __FIXTURE_B64__ = %s; const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const S = window.__SHEETPI__;
%s
%s
try {
const files = await import('/src/files.ts');
// “另存为”得到的另一个文件（名字不同）：写出的字节放在 saved 里
const saved = { bytes: new Uint8Array(0), lastModified: 1800000000000 };
const savedHandle = {
  name: 'IdentityCopy.xlsx', kind: 'file',
  getFile: async () => new File([saved.bytes], 'IdentityCopy.xlsx', { lastModified: saved.lastModified }),
  createWritable: async () => {
    const chunks = [];
    return {
      write: async (b) => { chunks.push(new Uint8Array(b)); },
      close: async () => {
        const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let off = 0;
        for (const c of chunks) { out.set(c, off); off += c.length; }
        saved.bytes = out; saved.lastModified += 1000;
      },
    };
  },
};
window.showOpenFilePicker = async () => [mkHandle('Identity.xlsx')];
const r1 = await files.openFile();
await S.loadSnapshot(r1.snapshot, r1.name, r1.ref); await sleep(900);
const key1 = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '另存为前建的页面', html: '<!doctype html><html><body>x</body></html>' });
await sleep(800); await sleep(1500);
const rowsBeforeSaveAs = await identityRows();
// 工具栏“另存为”，保存选择器给出一个名字不同的新文件
window.showSaveFilePicker = async () => savedHandle;
[...document.querySelectorAll('button')].find(b => b.title === '另存为')?.click();
let renamed = false;
for (let i = 0; i < 25; i++) { await sleep(400); renamed = S.docs().slice(-1)[0]?.name === 'IdentityCopy.xlsx'; if (renamed && saved.bytes.length) break; }
await sleep(1200);
const rowsAfterSaveAs = await identityRows();
let confirms = 0; const origConfirm = window.confirm; window.confirm = () => { confirms++; return true; };
await S.closeDoc(S.docs().slice(-1)[0].key);
window.confirm = origConfirm;
await sleep(700);
// 打开“另存为”出来的文件
window.showOpenFilePicker = async () => [savedHandle];
const r2 = await files.openFile();
await S.loadSnapshot(r2.snapshot, r2.name, r2.ref); await sleep(1600);
const key2 = S.docs().slice(-1)[0].key;
const pagesOfSavedAsFile = S.pages().map((p) => p.title);
// 原文件再打开：页面已经跟着另存为的文件走了
window.showOpenFilePicker = async () => [mkHandle('Identity.xlsx')];
const r3 = await files.openFile();
await S.loadSnapshot(r3.snapshot, r3.name, r3.ref); await sleep(1500);
const pagesOfOriginalFile = S.pages().map((p) => p.title);
return {
  renamed, savedSize: saved.bytes.length, confirmsOnClose: confirms,
  pagesOfSavedAsFile, pagesOfOriginalFile,
  identityRowsBeforeSaveAs: rowsBeforeSaveAs.length, identityRowsAfterSaveAs: rowsAfterSaveAs.length,
  identityRowTitlesAfterSaveAs: rowsAfterSaveAs.map((r) => r.titles),
  key1, key2, sameKey: key1 === key2,
};
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
})()""" % (repr(fixture_b64()), IDENTITY_ROWS, FAKE_HANDLE))


@probe("Fix8_pages_follow_moved_path_doc")
def _(send, ev):
    return ev(r"""(async () => { const __FIXTURE_B64__ = %s; const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const S = window.__SHEETPI__;
try {
const conv = await import('/src/convert.ts');
// 桌面端（按路径打开）：同一个文件换了目录，路径变了、标签 key 也变了，页面要按“文件身份”找回。
// （另存为同理：另存为时应用会把页面索引换到新文件的身份上，浏览器句柄版的另存为见 Fix7；
//   这里没法在 headless 里真写磁盘，所以用“同一份内容换一个路径”来模拟。）
// 浏览器里路径文档的身份戳要显式给（桌面端由 readFileStamp 从磁盘读取）。
const bytes = Uint8Array.from(atob(__FIXTURE_B64__), (ch) => ch.charCodeAt(0));
const ab = () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const stamp = { mtime: 1, size: bytes.length };
await S.loadSnapshot(await conv.xlsxToSnapshot(ab()), 'A.xlsx', { name: 'A.xlsx', path: '/tmp/A.xlsx', stamp }); await sleep(900);
const keyA = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '换了目录的路径文档的页面', html: '<!doctype html><html><body>p</body></html>' });
await sleep(800); await sleep(1500);
await S.closeDoc(S.docs().slice(-1)[0].key);
await sleep(700);
await S.loadSnapshot(await conv.xlsxToSnapshot(ab()), 'A.xlsx', { name: 'A.xlsx', path: '/tmp/moved/A.xlsx', stamp }); await sleep(1500);
const keyB = S.docs().slice(-1)[0].key;
const pagesOfMovedPath = S.pages().map((p) => p.title);
// 对照：路径和内容都不同的另一个文件，不该看到这些页面
const snapC = { id: 'p' + Math.random().toString(36).slice(2, 8), name: 'OtherPath.xlsx', sheetOrder: ['s1'], styles: {}, sheets: { s1: { id: 's1', name: 'Sheet1', rowCount: 4000, columnCount: 26, cellData: { 0: { 0: { v: '别的文件', t: 1 } } }, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } } } };
await S.loadSnapshot(snapC, 'C.xlsx', { name: 'C.xlsx', path: '/tmp/C.xlsx', stamp: { mtime: 3, size: 500 } }); await sleep(1500);
const pagesOfOtherPath = S.pages().map((p) => p.title);
return { keyA, keyB, sameKey: keyA === keyB, pagesOfMovedPath, pagesOfOtherPath };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
})()""" % (repr(fixture_b64()),))


@probe("Fix9_no_false_confirm_after_page_ops")
def _():
    return r"""
// 只改了页面（已单独落盘）的标签，关闭时不应弹“未保存”确认——连续两次页面操作也一样；
// 页面之外还有修改时才弹
const closeCounting = async (key, ret) => {
  let confirms = 0; const oc = window.confirm; window.confirm = () => { confirms++; return ret; };
  try { await S.closeDoc(key); } finally { window.confirm = oc; }
  await sleep(400);
  return { confirms, closed: !S.docs().some((d) => d.key === key) };
};
const out = {};
// A) 新建一张页面
await S.loadSnapshot(mk({ 0: { 0: C('a') } }, 'OnePage'), 'OnePage.xlsx', { name: 'OnePage.xlsx', path: '/tmp/fix9-OnePage.xlsx' }); await sleep(1000);
let key = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '页面一', html: '<!doctype html><html><body>a</body></html>' }); await sleep(1300);
out.onePageOp = await closeCounting(key, false);
// B) 连续新建两张
await S.loadSnapshot(mk({ 0: { 0: C('b') } }, 'TwoPages'), 'TwoPages.xlsx', { name: 'TwoPages.xlsx', path: '/tmp/fix9-TwoPages.xlsx' }); await sleep(1000);
key = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '页面一', html: '<!doctype html><html><body>a</body></html>' }); await sleep(700);
await S.runTask('page-create', { title: '页面二', html: '<!doctype html><html><body>b</body></html>' }); await sleep(1300);
out.twoPageOps = await closeCounting(key, true);
await S.loadSnapshot(mk({ 0: { 0: C('b') } }, 'TwoPages'), 'TwoPages.xlsx', { name: 'TwoPages.xlsx', path: '/tmp/fix9-TwoPages.xlsx' }); await sleep(1300);
out.pagesAfterTwoOpsReopen = S.pages().map((p) => p.title);
// C) 新建后改名
await S.loadSnapshot(mk({ 0: { 0: C('c') } }, 'RenamePage'), 'RenamePage.xlsx', { name: 'RenamePage.xlsx', path: '/tmp/fix9-RenamePage.xlsx' }); await sleep(1000);
key = S.docs().slice(-1)[0].key;
const pg = await S.runTask('page-create', { title: '要改名的页面', html: '<!doctype html><html><body>c</body></html>' }); await sleep(700);
await S.runTask('page-update', { id: pg.id, title: '改过名' }); await sleep(1300);
out.createThenRename = await closeCounting(key, true);
await S.loadSnapshot(mk({ 0: { 0: C('c') } }, 'RenamePage'), 'RenamePage.xlsx', { name: 'RenamePage.xlsx', path: '/tmp/fix9-RenamePage.xlsx' }); await sleep(1300);
out.pagesAfterRenameReopen = S.pages().map((p) => p.title);
// D) 对照：先改单元格再建页面 → 有页面之外的修改，关闭要弹确认
await S.loadSnapshot(mk({ 0: { 0: C('d') } }, 'CellPlusPage'), 'CellPlusPage.xlsx', { name: 'CellPlusPage.xlsx', path: '/tmp/fix9-CellPlusPage.xlsx' }); await sleep(1000);
key = S.docs().slice(-1)[0].key;
api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('未保存的修改'); await sleep(900);
await S.runTask('page-create', { title: '页面', html: '<!doctype html><html><body>d</body></html>' }); await sleep(1300);
out.cellEditPlusPage = await closeCounting(key, false);
await closeCounting(key, true);
return out;
"""


@probe("Fix10_evicted_page_only_close")
def _():
    return r"""
// 只改了页面、且标签快照被内存回收（evicted）之后关闭：页面已落盘、身份算过，不应弹确认
const ref = { name: 'EvictMe.xlsx', stamp: { mtime: 1700000000000, size: 7000 } };
await S.loadSnapshot(mk({ 0: { 0: C('evict') } }, 'EvictMe'), 'EvictMe.xlsx', { name: ref.name, stamp: { ...ref.stamp } }); await sleep(1200);
const key = S.docs().slice(-1)[0].key;
await S.runTask('page-create', { title: '被释放前的页面', html: '<!doctype html><html><body>x</body></html>' });
await sleep(1400);
for (let i = 0; i < 6; i++) { await S.loadSnapshot(mk({ 0: { 0: C('other' + i) } }, 'Other' + i), 'Other' + i + '.xlsx', null); await sleep(700); }
await sleep(800);
const evictedDoc = S.docs().find((d) => d.key === key);
let confirms = 0; const oc = window.confirm; window.confirm = () => { confirms++; return false; };
await S.closeDoc(key);
window.confirm = oc;
const stillOpen = S.docs().some((d) => d.key === key);
if (stillOpen) { window.confirm = () => true; await S.closeDoc(key); window.confirm = oc; await sleep(400); }
await S.loadSnapshot(mk({ 0: { 0: C('evict') } }, 'EvictMe'), 'EvictMe.xlsx', { name: ref.name, stamp: { ...ref.stamp } }); await sleep(1400);
return { evicted: !!evictedDoc?.evicted, confirms, stillOpen, pagesAfterReopen: S.pages().map((p) => p.title) };
"""


def _wait_ready(ev, timeout=40):
    """刷新后等应用的调试钩子重新就绪。"""
    deadline = time.time() + timeout
    while time.time() < deadline:
        time.sleep(0.6)
        try:
            if ev("!!(window.__SHEETPI__ && window.__SHEETPI__.api && typeof window.__SHEETPI__.runTask === 'function')"):
                return True
        except Exception:
            pass
    return False


@probe("Fix11_no_false_confirm_after_refresh")
def _(send, ev):
    """只改了页面 → 刷新（会话恢复）→ 关闭：不弹确认，页面能找回。两种情形：
    (1) 刷新后直接关闭这个还没被打开过的后台标签；(2) 它先被内存回收、再关闭。
    对照：改了单元格的标签刷新后关闭仍然要弹确认。这个探针会刷新页面，必须排在文件最后。"""
    before = ev(js(r"""
const files = await import('/src/files.ts');
// 前面的探针留下了带“存不进 IndexedDB 的句柄”的文档，恢复点会写不进去：先把它们全部关掉
{ const oc = window.confirm; window.confirm = () => true; try { for (const d of [...S.docs()]) { try { await S.closeDoc(d.key); } catch (e) {} } } finally { window.confirm = oc; } }
await sleep(600);
const open = async (name, cell, extra) => { await S.loadSnapshot(mk({ 0: { 0: C(cell) } }, name.replace('.xlsx', '')), name, extra); await sleep(1200); };
await open('RefreshPages.xlsx', 'v', { name: 'RefreshPages.xlsx', stamp: { mtime: 1700000000000, size: 7000 } });
await S.runTask('page-create', { title: '刷新前的页面一', html: '<!doctype html><html><body>x</body></html>' }); await sleep(700);
await open('RefreshPages2.xlsx', 'v2', { name: 'RefreshPages2.xlsx', stamp: { mtime: 1700000000000, size: 7000 } });
await S.runTask('page-create', { title: '刷新前的页面二', html: '<!doctype html><html><body>y</body></html>' }); await sleep(700);
// 对照：另一个标签只改单元格（它是保存恢复点时的当前标签，所以另外两个是后台标签）
await open('RefreshCells.xlsx', 'w', null);
api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('没保存的修改'); await sleep(3600);
const sess = await files.loadSession();
return { session: (sess?.docs ?? []).map((d) => ({ name: d.name, dirty: !!d.dirty, pagesOnly: !!d.pagesOnly, pages: (d.snapshot?.__pages ?? []).map((p) => p.title) })) };
"""))
    send("Page.reload", {"ignoreCache": False})
    if not _wait_ready(ev):
        return {"before": before, "PROBE_ERROR": "刷新后页面未就绪"}
    # 等会话恢复（标签列表稳定下来）
    last = None
    for _ in range(30):
        time.sleep(0.6)
        try:
            cur = ev("JSON.stringify(window.__SHEETPI__.docs().map((d) => d.name))")
        except Exception:
            continue
        if cur and cur == last and "RefreshPages2.xlsx" in cur:
            break
        last = cur
    time.sleep(1.2)
    after = ev(js(r"""
const closeCount = async (name, ret) => {
  const doc = S.docs().find((d) => d.name === name);
  if (!doc) return { found: false };
  let confirms = 0; const oc = window.confirm; window.confirm = () => { confirms++; return ret; };
  try { await S.closeDoc(doc.key); } finally { window.confirm = oc; }
  await sleep(500);
  return { found: true, confirms, closed: !S.docs().some((d) => d.key === doc.key) };
};
// (1) 刷新后直接关闭一个从没被打开过的后台页面标签
const backgroundNeverOpened = await closeCount('RefreshPages.xlsx', false);
// (2) 另一个先被内存回收，再关闭
for (let i = 0; i < 6; i++) { await S.loadSnapshot(mk({ 0: { 0: C('filler' + i) } }, 'Filler' + i), 'Filler' + i + '.xlsx', null); await sleep(700); }
await sleep(900);
const evictedDoc = S.docs().find((d) => d.name === 'RefreshPages2.xlsx');
const evictedThenClosed = await closeCount('RefreshPages2.xlsx', false);
// 对照：只改了单元格的标签（此时也在后台、可能同样被回收）关闭要弹确认
const cellsOnly = await closeCount('RefreshCells.xlsx', true);
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'RefreshPages'), 'RefreshPages.xlsx', { name: 'RefreshPages.xlsx', stamp: { mtime: 1700000000000, size: 7000 } }); await sleep(1400);
const pagesOfFirst = S.pages().map((p) => p.title);
await S.loadSnapshot(mk({ 0: { 0: C('v2') } }, 'RefreshPages2'), 'RefreshPages2.xlsx', { name: 'RefreshPages2.xlsx', stamp: { mtime: 1700000000000, size: 7000 } }); await sleep(1400);
const pagesOfSecond = S.pages().map((p) => p.title);
return { backgroundNeverOpened, evicted: !!evictedDoc?.evicted, evictedThenClosed, cellsOnly, pagesOfFirst, pagesOfSecond };
"""))
    return {"before": before, "afterRefresh": after}


if __name__ == "__main__":
    run(PROBES)
