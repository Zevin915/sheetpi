#!/usr/bin/env python3
"""工作表管理面板探针 · 重命名 / 复制 / 上移 / 下移 / 护栏 / 快照回环 / 拖标签实测 / 截图与对比度。

运行（先在工作副本里起 dev server：pnpm dev --port 5194；解释器用主仓库的 .venv；
浏览器只会经静音的 harness.py 启动，不开语音、不播音）：
    cd <仓库的工作树目录>
    SHEETPI_URL=http://localhost:5194/ .venv/bin/python3 audit-tools/probes/sheets_panel_probe.py

覆盖：
    setup_smoke      三张表（甲/乙/丙）+ 跨表公式 + 图表 + 页面；面板打开、按钮齐全、提示语在
    rename_ok        重命名 乙→销售明细：表名/顺序/数据/公式值/图表归属/页面/活动表 全部核对
    rename_rejected  重名、非法字符被拒绝且有提示，原名不变；取消（prompt 返回 null）不改名
    copy_sheet       复制丙（带样式+公式+图表）：副本名「丙 （副本）」排在原表后，数据/样式在，
                     图表/页面归属如实核对；删除副本沿用确认框（confirm=false 不删）
    move_up_down     上移×2 / 下移×1：顺序、数据、公式值、图表归属、活动表；边界提示
    guardrails       只剩一张表时隐藏/删除被拒
    snapshot_roundtrip 快照保存→重新加载：以上全部还在（核对快照数据，不只看界面）
    drag_tab_test    真实鼠标拖拽底部标签（CDP Input 事件），实测能否排序
    screenshots      浅色/深色各一张面板截图存 evidence，并实测面板文字对比度 ≥ 4.5:1
    rename_aligns_charts      改名后图表记录缓存表名按 id 对齐：面板改名 + 直连引擎命令（模拟右键）各一次，
                              核对快照 __charts 的 sheetName/sourceSheetName、图表编辑器读到的字段、AI 图表清单；快照回环仍成立
    rename_aligns_cross_source 图表在甲、数据在乙：改乙的名 sourceSheetName 跟着变、所在表不动；
                              含无 sourceSheetId 的老记录兜底路径
"""
import base64
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import PROJ, probe, PROBES, run, js  # noqa: E402

EVIDENCE = PROJ / "audit-tools" / "evidence" / "screenshots" / "sheets-panel"

# 工作簿：甲(数据)/乙(A1=42)/丙(品类表 + =乙!A1 公式 + 带样式格子)
BUILD_BOOK = r"""
const snap = {
  id: 'wb1', name: '面板探针.xlsx',
  sheetOrder: ['sa', 'sb', 'sc'],
  sheets: {
    sa: { id: 'sa', name: '甲', rowCount: 100, columnCount: 20,
      cellData: { 0: { 0: { v: '甲A1' } }, 1: { 0: { v: 11 }, 1: { v: 12 } } },
      freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } },
    sb: { id: 'sb', name: '乙', rowCount: 100, columnCount: 20,
      cellData: { 0: { 0: { v: '乙A1' } }, 1: { 0: { v: 42 } } },
      freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } },
    sc: { id: 'sc', name: '丙', rowCount: 100, columnCount: 20,
      cellData: {
        0: { 0: { v: '品类' }, 1: { v: '数量' } },
        1: { 0: { v: '苹果' }, 1: { v: 3 } },
        2: { 0: { v: '香蕉' }, 1: { v: 5 } },
        3: { 0: { v: '合计' }, 1: { v: 8 } },
        5: { 0: { f: '=乙!A1' } },
        7: { 1: { v: '带样式', s: 1 } },
      },
      freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } },
  },
  styles: { 1: { bl: 1, bg: { rgb: '#fff2cc' } } },
};
"""

PANEL_HELPERS = r"""
const sleep0 = sleep;
const openPanel = async () => {
  if (document.querySelector('.sheet-mgr-list')) return true;
  const btn = [...document.querySelectorAll('.fb-btn')].find((b) => (b.title || '').includes('管理工作表'));
  if (!btn) return false;
  btn.click();
  await sleep0(350);
  return !!document.querySelector('.sheet-mgr-list');
};
const closePanel = async () => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await sleep0(250);
};
const rows = () => [...document.querySelectorAll('.sheet-mgr-row')];
const rowByName = (name) => rows().find((r) => (r.querySelector('.sheet-mgr-name')?.textContent ?? '') === name);
const checkRow = async (name, want = true) => {
  const r = rowByName(name);
  if (!r) return 'row not found: ' + name;
  const input = r.querySelector('input[type=checkbox]');
  if (!!input.checked !== want) { input.click(); await sleep0(150); }
  return null;
};
const act = async (label) => {
  const b = [...document.querySelectorAll('.sheet-mgr-actions button')].find((x) => x.textContent === label);
  if (!b) return 'button not found: ' + label;
  b.click();
  await sleep0(600);
  return null;
};
const toast = () => document.querySelector('.toast')?.textContent ?? '';
/* 应用内输入弹窗（appPrompt，Windows 第二批 ③ 后替代 window.prompt）：等弹窗、填值、点确认。
   输入框是非受控的（确认时从 DOM 读值），直接 set value 即可，不必派发 input 事件。
   等不到弹窗/按钮直接抛错（探针记 PROBE_ERROR，不让错误静默混进结果）。 */
const answerPrompt = async (value, timeout = 4000) => {
  const t0 = Date.now();
  let input = null;
  while (Date.now() - t0 < timeout) {
    input = document.querySelector('.modal-mask .modal .modal-input');
    if (input) break;
    await sleep0(100);
  }
  if (!input) throw new Error('prompt modal not found');
  input.value = value;
  const ok = document.querySelector('.modal-mask .modal-actions button.primary');
  if (!ok) throw new Error('prompt ok button not found');
  ok.click();
  await sleep0(600);
};
/* 取消路径：点弹窗「取消」（不能派发 Escape——会连带关掉工作表面板） */
const cancelPrompt = async (timeout = 4000) => {
  const t0 = Date.now();
  let modal = null;
  while (Date.now() - t0 < timeout) {
    modal = document.querySelector('.modal-mask .modal');
    if (modal) break;
    await sleep0(100);
  }
  if (!modal) throw new Error('prompt modal not found');
  const cancel = [...modal.querySelectorAll('.modal-actions button')].find((b) => !b.classList.contains('primary'));
  if (!cancel) throw new Error('prompt cancel button not found');
  cancel.click();
  await sleep0(600);
};
const panelNames = () => rows().map((r) => r.querySelector('.sheet-mgr-name')?.textContent);
const orderState = async () => {
  const m = S.meta(true);
  return { order: m.sheets.map((s) => ({ id: s.id, name: s.name, hidden: s.hidden })), active: m.activeSheetName, activeId: m.activeSheetId };
};
const cellOf = (sheetName, a1) => {
  const sh = api.getActiveWorkbook().getSheetByName(sheetName);
  const rg = sh.getRange(a1);
  return { v: rg.getValue(), d: rg.getDisplayValue(), f: rg.getFormula?.() ?? null };
};
const snapSheets = (snap) => Array.isArray(snap.sheets) ? snap.sheets : Object.values(snap.sheets ?? {});
const chartInfo = async () => {
  const snap = await S.getSnapshot();
  return (snap.__charts ?? []).map((c) => ({ title: c.title, sheetId: c.sheetId, sheetName: c.sheetName, source: c.source }));
};
/* 快照里图表记录的表名（所在表 + 数据来源表） */
const chartNamesInSnap = async () => {
  const snap = await S.getSnapshot();
  return (snap.__charts ?? []).map((c) => ({
    title: c.title, sheetName: c.sheetName, sheetId: c.sheetId,
    sourceSheetName: c.sourceSheetName ?? null, sourceSheetId: c.sourceSheetId ?? null,
  }));
};
/* 打开图表编辑器（点图表浮层上的 ✎），读「分类轴」字段 chips 的文字：
   字段名来自来源表的表头——读对了表，chips 就是那张表的列名 */
const openChartEditorFields = async (idx = 0) => {
  const btns = [...document.querySelectorAll('.chart-edit')];
  const btn = btns[idx];
  if (!btn) return { error: `找不到图表浮层（.chart-edit #${idx}，共 ${btns.length} 个）` };
  btn.click();
  await sleep0(700);
  const chips = [...document.querySelectorAll('.chart-field-chip')].map((b) => b.textContent);
  const empty = document.querySelector('.assign-empty')?.textContent ?? null;
  return { chips, empty };
};
const closeChartEditor = async () => {
  const cancel = [...document.querySelectorAll('button')].find((b) => b.textContent === '取消');
  if (cancel) cancel.click();
  await sleep0(300);
};
/* AI 图表清单里的表名 */
const aiChartSheets = () => S.runTask('chart-list', {}).then((r) => (r.charts ?? []).map((c) => ({ title: c.title, sheet: c.sheet })));
/* 图表浮层只渲染活动表上的图表（ChartLayer 每 500ms 轮询一次活动表），切表后多等一拍 */
const activateSheet = async (name) => {
  await S.agentRun('sheet_op', { action: 'activate', name });
  await sleep0(1100);
};
"""

BUILD_AND_ATTACH = BUILD_BOOK + PANEL_HELPERS + r"""
await S.loadSnapshot(snap, '面板探针.xlsx', null);
await sleep0(900);
await S.runTask('chart-create', { sheet: '丙', range: 'A1:B4', kind: 'bar', title: '数量图表' });
await sleep0(400);
await S.runTask('page-create', { title: '说明页面', html: '<p>页面内容</p>' });
await sleep0(400);
"""


@probe("setup_smoke")
def _():
    return BUILD_AND_ATTACH + r"""
const opened = await openPanel();
const names = panelNames();
const actionButtons = [...document.querySelectorAll('.sheet-mgr-actions button')].map((b) => b.textContent);
const hint = document.querySelector('.sheet-mgr-hint')?.textContent ?? '';
const st = await orderState();
const out = {
  opened, names, actionButtons,
  hintHasRightClick: hint.includes('右键'),
  hint,
  order: st.order, active: st.active,
  formula: cellOf('丙', 'A6'),
  charts: await chartInfo(),
  pages: S.pages(),
};
await closePanel();
return out;
"""


@probe("rename_ok")
def _():
    return BUILD_AND_ATTACH + r"""
await openPanel();
await checkRow('乙');
const renameP = act('重命名');
await answerPrompt('销售明细');
await renameP;
const toastMsg = toast();
const st = await orderState();
const formula = cellOf('丙', 'A6');
const renamedData = cellOf('销售明细', 'A2');
const charts = await chartInfo();
const pages = S.pages();
const panelNamesAfter = panelNames();
await closePanel();
return {
  toastMsg, st, formula, renamedData, charts, pages,
  panelNames: panelNamesAfter,
};
"""


@probe("rename_rejected")
def _():
    return BUILD_AND_ATTACH + r"""
await openPanel();
await checkRow('乙');
let results = {};
// 1) 重名（撞已有的 甲）
let p1 = act('重命名');
await answerPrompt('甲');
await p1;
results.dupToast = toast();
// 2) 非法字符
let p2 = act('重命名');
await answerPrompt('坏/名字');
await p2;
results.illegalToast = toast();
// 3) 取消（先等上一条 toast 过期 2.5s，避免读到旧提示）
await sleep0(2700);
let p3 = act('重命名');
await cancelPrompt();
await p3;
results.cancelToast = toast();
const st = await orderState();
results.orderAfter = st.order.map((s) => s.name);
results.namesUnchanged = JSON.stringify(results.orderAfter) === JSON.stringify(['甲', '乙', '丙']);
await closePanel();
return results;
"""


@probe("copy_sheet")
def _():
    return BUILD_AND_ATTACH + r"""
await openPanel();
await checkRow('丙');
await act('复制');
const toastMsg = toast();
const st = await orderState();
const names = st.order.map((s) => s.name);
const copyName = names.includes('丙 （副本）') ? '丙 （副本）' : null;
const out = { toastMsg, names, copyName, active: st.active };
if (copyName) {
  out.copyData = cellOf(copyName, 'A1');
  out.copyFormula = cellOf(copyName, 'A6');          // 公式跟着复制，值要正确
  out.srcFormula = cellOf('丙', 'A6');
  const snap = await S.getSnapshot();
  const sheets = snapSheets(snap);
  const src = sheets.find((s) => s.name === '丙');
  const cp = sheets.find((s) => s.name === copyName);
  out.copyStyleCell = cp?.cellData?.['7']?.['1'] ?? null;
  out.srcStyleCell = src?.cellData?.['7']?.['1'] ?? null;
  out.styleResolvedEqual = JSON.stringify(snap.styles?.[out.copyStyleCell?.s]) === JSON.stringify(snap.styles?.[out.srcStyleCell?.s]);
  // 图表归属：仍属原表 sc（应用内图表按 sheetId 记账，副本是新 id，不跟着复制）
  out.charts = await chartInfo();
  out.copyIdInSheetOrder = snap.sheetOrder?.includes(cp?.id);
  out.pages = S.pages();
}
// 删除副本：确认框取消 → 不删；确认 → 删除（沿用现有确认流程）
await checkRow(copyName);
window.confirm = () => false;
await sleep0(2700); // 等复制 toast 过期，避免读到旧提示
await act('删除选中');
out.deleteCancelToast = toast();
out.stillThere = panelNames().includes(copyName);
window.confirm = () => true;
await act('删除选中');
out.deleteToast = toast();
out.afterDeleteNames = (await orderState()).order.map((s) => s.name);
await closePanel();
return out;
"""


@probe("move_up_down")
def _():
    return BUILD_AND_ATTACH + r"""
await openPanel();
const out = {};
// 末表「丙」上移两次：[甲,乙,丙] → [甲,丙,乙] → [丙,甲,乙]
await checkRow('丙');
await act('上移');
out.afterUp1 = (await orderState()).order.map((s) => s.name);
await checkRow('丙');
await act('上移');
out.afterUp2 = (await orderState()).order.map((s) => s.name);
out.activeAfterMoves = (await orderState()).active;
// 边界：丙已在最前，再上移 → 提示且不动
await checkRow('丙');
await act('上移');
out.boundaryTopToast = toast();
out.afterBoundary = (await orderState()).order.map((s) => s.name);
// 下移一次：[丙,甲,乙] → [甲,丙,乙]
await checkRow('丙');
await act('下移');
out.afterDown1 = (await orderState()).order.map((s) => s.name);
// 边界：乙在最后，下移 → 提示
await checkRow('乙');
await act('下移');
out.boundaryBottomToast = toast();
// 数据与公式值仍正确
out.data = { jiaA1: cellOf('甲', 'A1'), jiaB2: cellOf('甲', 'B2') };
out.formula = cellOf('丙', 'A6');
out.charts = await chartInfo();
out.pages = S.pages();
await closePanel();
return out;
"""


@probe("guardrails")
def _():
    return BUILD_BOOK + PANEL_HELPERS + r"""
// 单表工作簿：隐藏/删除最后一张可见表都要被拒
const snap1 = {
  id: 'wb2', name: '单表.xlsx', sheetOrder: ['only'],
  sheets: { only: { id: 'only', name: '甲', rowCount: 50, columnCount: 10,
    cellData: { 0: { 0: { v: '唯一' } } }, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } } },
  styles: {},
};
await S.loadSnapshot(snap1, '单表.xlsx', null);
await sleep0(900);
await openPanel();
await checkRow('甲');
window.confirm = () => true;
await act('隐藏选中');
const hideToast = toast();
await sleep0(2700);
await act('删除选中');
const deleteToast = toast();
const st = await orderState();
const panelNamesAfter = panelNames();
await closePanel();
return { hideToast, deleteToast, sheetsLeft: st.order.map((s) => ({ name: s.name, hidden: s.hidden })), panelNamesAfter };
"""


@probe("snapshot_roundtrip")
def _():
    return BUILD_AND_ATTACH + r"""
// 在面板里做一轮操作：改名 + 复制 + 移动，然后存快照 → 重新加载 → 逐项核对
await openPanel();
await checkRow('乙');
let pRename2 = act('重命名');
await answerPrompt('销售明细');
await pRename2;
await checkRow('丙');
await act('复制');
await checkRow('丙');
await act('上移');
await closePanel();
await sleep0(300);
const st1 = await orderState();
const snapSaved = await S.getSnapshot();
const charts1 = (snapSaved.__charts ?? []).map((c) => ({ title: c.title, sheetId: c.sheetId }));
const pages1 = (snapSaved.__pages ?? []).map((p) => p.title);
await S.loadSnapshot(snapSaved, '回环.xlsx', null);
await sleep0(1200);
const st2 = await orderState();
const snap2 = await S.getSnapshot();
const sheets2 = snapSheets(snap2);
const byName = (n) => sheets2.find((s) => s.name === n);
const fub = byName('丙');
const fubCopy = byName('丙 （副本）');
return {
  afterOps: st1.order.map((s) => s.name),
  afterReload: st2.order.map((s) => s.name),
  orderSame: JSON.stringify(st1.order.map((s) => s.name)) === JSON.stringify(st2.order.map((s) => s.name)),
  activeBeforeReload: st1.active,
  activeAfterReload: st2.active,
  dataStill: {
    yi: cellOf('销售明细', 'A2'),
    yiA1: cellOf('销售明细', 'A1'),
    bingA1: cellOf('丙', 'A1'),
    bingFormulaValue: cellOf('丙', 'A6').v,
    copyData: fubCopy ? cellOf('丙 （副本）', 'A1') : null,
    copyFormulaValue: fubCopy ? cellOf('丙 （副本）', 'A6').v : null,
  },
  charts1, charts2: (snap2.__charts ?? []).map((c) => ({ title: c.title, sheetId: c.sheetId })),
  chartSheetStillExists: (snap2.__charts ?? []).every((c) => sheets2.some((s) => s.id === c.sheetId)),
  pages1, pages2: (snap2.__pages ?? []).map((p) => p.title),
  copyStyleCell: fubCopy?.cellData?.['7']?.['1'] ?? null,
  styleOk: JSON.stringify(snap2.styles?.[fubCopy?.cellData?.['7']?.['1']?.s]) === JSON.stringify(snap2.styles?.[fub?.cellData?.['7']?.['1']?.s]),
};
"""


@probe("drag_tab_test")
def _(send, ev):
    import time
    # 真实鼠标事件拖拽 Univer 底部工作表标签：把第 1 个标签拖到第 2 个标签的位置
    # 需要先有一份多表文档（借助 setup 的构建探针）；这里直接建一份
    ev(js(BUILD_BOOK + PANEL_HELPERS + r"""
await S.loadSnapshot(snap, '拖拽测试.xlsx', null);
await sleep0(900);
true;
"""))
    tabs = ev(r"""
(() => {
  const t = [...document.querySelectorAll('[data-u-comp="slide-tab-item"]')];
  return t.map((el) => { const r = el.getBoundingClientRect(); return { id: el.dataset.id, text: el.textContent, x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width }; });
})()
""")
    if len(tabs) < 2:
        return {"tabs": tabs, "error": "找不到底部工作表标签"}
    order_before = ev("window.__SHEETPI__.meta(true).sheets.map((s) => s.name)")
    sx, sy = tabs[0]["x"], tabs[0]["y"]
    tx, ty = tabs[1]["x"], tabs[1]["y"]
    # CDP Input 派发真实鼠标序列：按下 → 分步移动 → 松开
    send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": sx, "y": sy, "button": "none"})
    send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": sx, "y": sy, "button": "left", "clickCount": 1})
    steps = 8
    for i in range(1, steps + 1):
        nx = sx + (tx - sx) * i / steps
        ny = sy + (ty - sy) * i / steps
        send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": nx, "y": ny, "button": "left", "buttons": 1})
    send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": tx, "y": ty, "button": "left", "clickCount": 1})
    time.sleep(1.0)
    order_after = ev("window.__SHEETPI__.meta(true).sheets.map((s) => s.name)")
    return {
        "tabs": tabs,
        "order_before": order_before,
        "order_after": order_after,
        "reordered": order_before != order_after,
        "note": "Univer 1.4 桌面版 SheetBarItem 只有 onClick/onKeyDown，容器还有 onDragStart preventDefault（源码证据）；这里用真实鼠标事件实测",
    }


@probe("screenshots")
def _(send, ev):
    import time
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    out = {}
    CONTRAST_JS = r"""
(() => {
  const parseC = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
  const effBg = (el) => {
    let layers = [];
    for (let e = el; e; e = e.parentElement) {
      const c = parseC(getComputedStyle(e).backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
    }
    if (!layers.length) return { r: 255, g: 255, b: 255, a: 1 };
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg);
    return bg;
  };
  const targets = [
    ['hint', '.sheet-mgr-hint'],
    ['name', '.sheet-mgr-name'],
    ['actionBtn', '.sheet-mgr-actions button'],
    ['tag', '.sheet-mgr-tag'],
    ['title', '.popover-title'],
  ];
  const res = {};
  for (const [key, sel] of targets) {
    const el = document.querySelector(sel);
    if (!el) { res[key] = 'missing'; continue; }
    const cs = getComputedStyle(el);
    const fg = parseC(cs.color);
    const bg = effBg(el);
    res[key] = { color: cs.color, bg: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`, ratio: Math.round(ratio(fg, bg) * 100) / 100 };
  }
  return res;
})()
"""
    def shoot(tag):
        # 建一份三表文档 → 打开面板 → 截图 + 对比度
        ev(js(BUILD_BOOK + PANEL_HELPERS + r"""
await S.loadSnapshot(snap, '截图用.xlsx', null);
await sleep0(900);
await openPanel();
true;
"""))
        time.sleep(0.6)
        data = send("Page.captureScreenshot", {"format": "png"})["data"]
        path = EVIDENCE / f"{tag}.png"
        path.write_bytes(base64.b64decode(data))
        contrast = ev(CONTRAST_JS)
        return {"saved": str(path), "contrast": contrast}

    out["light"] = shoot("light")
    # 深色：写偏好 → 刷新 → 重建文档再打开面板
    ev("localStorage.setItem('sheetpi.ui', JSON.stringify({ theme: 'dark' })); true")
    ev("location.reload()")
    deadline = time.time() + 40
    ready = False
    while time.time() < deadline:
        time.sleep(0.5)
        try:
            if ev("typeof window.__SHEETPI__==='object' && !!window.__SHEETPI__.api && typeof window.__SHEETPI__.runTask==='function'"):
                ready = True
                break
        except Exception:
            pass
    out["darkReady"] = ready
    time.sleep(2.5)
    out["dark"] = shoot("dark") if ready else {"error": "页面未就绪"}
    # 还原浅色，避免影响其它探针/会话
    ev("localStorage.setItem('sheetpi.ui', JSON.stringify({ theme: 'light' })); true")
    return out


@probe("rename_aligns_charts")
def _():
    return BUILD_BOOK + PANEL_HELPERS + r"""
// 改名后，图表记录里缓存的表名要跟着变（sheetName / sourceSheetName）：
//   第 1 步 面板改名 丙→销量（图表建在丙、数据也在丙，新记录带 sourceSheetId）
//   第 2 步 直接执行 sheet.command.set-worksheet-name 把 甲→首页（模拟右键菜单路径；图表2 建在甲）
//   第 3 步 存快照→重新加载，以上仍成立
await S.loadSnapshot(snap, '改名对齐.xlsx', null);
await sleep0(900);
await S.runTask('chart-create', { sheet: '丙', range: 'A1:B4', kind: 'bar', title: '丙图' });
await sleep0(400);
const out = {};
// ---- 第 1 步：面板改名 ----
await openPanel();
await checkRow('丙');
let pRename = act('重命名');
await answerPrompt('销量');
await pRename;
out.panelRenameToast = toast();
out.afterPanelRename = await chartNamesInSnap();
out.aiList1 = await aiChartSheets();
await activateSheet('销量');           // 图表浮层只显示活动表上的图
out.editor1 = await openChartEditorFields(0);
await closeChartEditor();
await activateSheet('甲');
await closePanel();
// ---- 第 2 步：直连引擎命令改名（模拟右键）----
// 给甲写一份带独特表头的数据，编辑器字段读对表时 chips 应是 ['指标','数值']
const shA = api.getActiveWorkbook().getSheetByName('甲');
shA.getRange(0, 0, 3, 2).setValues([['指标', '数值'], ['Q1', 11], ['Q2', 12]]);
await sleep0(200);
await S.runTask('chart-create', { sheet: '甲', range: 'A1:B3', kind: 'bar', title: '甲图' });
await sleep0(400);
const rb = await api.executeCommand('sheet.command.set-worksheet-name', { unitId: api.getActiveWorkbook().getId(), subUnitId: 'sa', name: '首页' });
out.directRenameOk = rb !== false;
await sleep0(400);
out.afterDirectRename = await chartNamesInSnap();
out.editor2 = await openChartEditorFields(0);   // 活动表是首页（甲改名而来），只有甲图在上面
await closeChartEditor();
out.aiList2 = await aiChartSheets();
// ---- 第 3 步：快照回环 ----
const snapSaved = await S.getSnapshot();
await S.loadSnapshot(snapSaved, '改名对齐回环.xlsx', null);
await sleep0(1200);
out.afterReload = await chartNamesInSnap();
out.editor2Reload = await openChartEditorFields(0);   // 重载后活动表=首页
await closeChartEditor();
await activateSheet('销量');
out.editor1Reload = await openChartEditorFields(0);
await closeChartEditor();
return out;
"""


@probe("rename_aligns_cross_source")
def _():
    return BUILD_BOOK + PANEL_HELPERS + r"""
// 图表在「甲」、数据在「乙」：改「乙」的名，sourceSheetName 要跟着变、所在表 sheetName 不动；
// 老记录（没有 sourceSheetId）走“旧名字等于被改名的表”兜底。
// 图表记录本来不会出现“所在表=甲、来源=乙”的组合（建图时二者同表），这里按记录结构手工构造：
// 先在乙上建图，再把记录的所在表改成甲（来源保持乙），走真实加载路径。
await S.loadSnapshot(snap, '来源对齐.xlsx', null);
await sleep0(900);
// 给乙写一份带独特表头的数据；编辑器读对来源表时 chips 应是 ['来源字段A','来源字段B']
const shB = api.getActiveWorkbook().getSheetByName('乙');
shB.getRange(0, 0, 3, 2).setValues([['来源字段A', '来源字段B'], ['x', 1], ['y', 2]]);
await sleep0(200);
await S.runTask('chart-create', { sheet: '乙', range: 'A1:B3', kind: 'bar', title: '跨表来源图' });
await sleep0(400);
let s1 = await S.getSnapshot();
const rec = (s1.__charts ?? [])[0];
if (!rec) return { error: '建图失败：快照里没有图表记录' };
rec.sheetId = 'sa'; rec.sheetName = '甲';   // 图表挪到甲上，数据来源保持乙
await S.loadSnapshot(s1, '来源对齐2.xlsx', null);
await sleep0(1200);
const out = { before: await chartNamesInSnap() };
// ---- 新格式记录（带 sourceSheetId）：直连命令改 乙→丁 ----
await api.executeCommand('sheet.command.set-worksheet-name', { unitId: api.getActiveWorkbook().getId(), subUnitId: 'sb', name: '丁' });
await sleep0(400);
out.afterRenameSource = await chartNamesInSnap();
out.editor = await openChartEditorFields(0);
await closeChartEditor();
out.aiList = await aiChartSheets();
// ---- 老格式记录（没有 sourceSheetId）：手动剥掉 id 再改 丁→戊，验证兜底 ----
const s2 = await S.getSnapshot();
for (const c of s2.__charts ?? []) delete c.sourceSheetId;
await S.loadSnapshot(s2, '来源对齐3.xlsx', null);
await sleep0(1200);
out.oldFormatBefore = await chartNamesInSnap();
await api.executeCommand('sheet.command.set-worksheet-name', { unitId: api.getActiveWorkbook().getId(), subUnitId: 'sb', name: '戊' });
await sleep0(400);
out.oldFormatAfter = await chartNamesInSnap();
out.oldEditor = await openChartEditorFields(0);
await closeChartEditor();
return out;
"""


if __name__ == "__main__":
    run(PROBES)
