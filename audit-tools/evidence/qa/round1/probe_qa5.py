#!/usr/bin/env python3
"""QA 验收探针 5：深色主题导出 / 图表增删改名导出 / 公式验证一致性（回归重点）。

运行：.venv/bin/python3 audit-tools/.work/qa/probe_qa5.py
导出文件写到 audit-tools/.work/qa/exports/，交给 schema/validate_xlsx.py。
"""
import base64, json, os, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "probes"))
from harness import probe, PROBES, run, js  # noqa: E402

QA_DIR = os.path.dirname(os.path.abspath(__file__))
EXPORT_DIR = os.path.join(QA_DIR, "exports")
os.makedirs(EXPORT_DIR, exist_ok=True)


def save_b64(name, b64):
    path = os.path.join(EXPORT_DIR, name)
    with open(path, "wb") as f:
        f.write(base64.b64decode(b64))
    return path


@probe("Q40_dark_theme_export")
def _(send, ev):
    setup = ev(js(r"""
const cells = { 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('a'), 1: C(10) }, 2: { 0: C('b'), 1: C(20) } };
const sh = await load(cells, 'DarkExport');
window.__cleanDirty = lastDoc().dirty;
window.__cleanStatus = document.querySelector('.status')?.textContent ?? null;
return { dirtyBefore: lastDoc().dirty, status: window.__cleanStatus };
"""))
    # 先验证：干净文档切换主题不应标“未保存”
    ev(js(r"""
await S.runTask('view', { action: 'theme', theme: 'dark' });
await sleep(1200);
return true;
"""))
    clean_dark = ev("""(async () => { const S = window.__SHEETX__; const snap = await S.getSnapshot(); const sd = Object.values(snap.sheets)[0]; return { dirty: S.docs().slice(-1)[0].dirty, status: document.querySelector('.status')?.textContent ?? null, defaultStyle: sd.defaultStyle ?? null }; })()""")
    ev(js(r"""
await S.runTask('view', { action: 'theme', theme: 'light' });
await sleep(1200);
return true;
"""))
    clean_light = ev("""(async () => { const S = window.__SHEETX__; const snap = await S.getSnapshot(); const sd = Object.values(snap.sheets)[0]; return { dirty: S.docs().slice(-1)[0].dirty, defaultStyle: sd.defaultStyle ?? null }; })()""")
    # 用户显式设置字色（这是真实修改），再看导出
    ev(js(r"""
const sh = api.getActiveWorkbook().getActiveSheet();
sh.getRange(1, 0).setFontColor('#FF0000');
await sleep(500);
return true;
"""))
    # 切深色
    ev(js(r"""
await S.runTask('view', { action: 'theme', theme: 'dark' });
await sleep(1200);
return true;
"""))
    state_dark = ev("""(async () => {
      const S = window.__SHEETX__;
      const snap = await S.getSnapshot();
      const sd = Object.values(snap.sheets)[0];
      const cellA2 = sd.cellData?.[1]?.[0];
      const styleOf = (c) => c && c.s ? (Array.isArray(snap.styles) ? snap.styles[c.s] : snap.styles?.[c.s]) : c;
      return { dirty: S.docs().slice(-1)[0].dirty, defaultStyle: sd.defaultStyle ?? null, A2style: styleOf(cellA2), theme: document.documentElement.getAttribute('data-theme') ?? document.body.className };
    })()""")
    # 切回浅色
    ev(js(r"""
await S.runTask('view', { action: 'theme', theme: 'light' });
await sleep(1200);
return true;
"""))
    state_light = ev("""(async () => {
      const S = window.__SHEETX__;
      const snap = await S.getSnapshot();
      const sd = Object.values(snap.sheets)[0];
      return { dirty: S.docs().slice(-1)[0].dirty, defaultStyle: sd.defaultStyle ?? null };
    })()""")
    # 再切深色并导出
    ev(js(r"""
await S.runTask('view', { action: 'theme', theme: 'dark' });
await sleep(1000);
return true;
"""))
    b64 = ev(js(r"""
const conv = await import('/src/convert.ts');
const snap = await S.getSnapshot();
const buf = await conv.snapshotToXlsx(snap);
let s = ''; const bytes = new Uint8Array(buf);
for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
return btoa(s);
"""))
    path = save_b64("dark_export.xlsx", b64) if isinstance(b64, str) else None
    ev(js(r"""
await S.runTask('view', { action: 'theme', theme: 'light' });
await sleep(600);
return true;
"""))
    return {"setup": setup, "cleanDark": clean_dark, "cleanLight": clean_light, "dark": state_dark, "light": state_light, "exportPath": path, "exportBytes": len(b64) if isinstance(b64, str) else None}


@probe("Q41_chart_export_lifecycle")
def _(send, ev):
    ev(js(r"""
const cells = { 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) }, 3: { 0: C('3月'), 1: C(90) } };
const sh = await load(cells, 'ChartLife', { extraSheets: [{ id: 's3', name: '数据表' }] });
sh.setActiveRange(sh.getRange(0, 0, 4, 2)); await sleep(400);
const c1 = await S.runTask('chart-create', { range: 'A1:B4', kind: 'bar', title: '季度图' });
const c2 = await S.runTask('chart-create', { range: 'A1:B4', kind: 'pie', title: '占比图' });
await sleep(900);
const charts = S.charts();
return { c1, c2, charts };
"""))
    out = {}
    out["created"] = ev("JSON.stringify(window.__SHEETX__.charts())")
    # 改名图表 + 改工作表名（图表应随表名一起换引用）
    out["renamed"] = ev(js(r"""
const list = window.__SHEETX__.charts();
const first = list[0];
const r1 = await S.runTask('chart-update', { id: first.id, title: '改名后的图' });
const r2 = await S.runTask('rename-sheet', { from: 'Sheet1', to: '销售额' });
await sleep(700);
return { r1, r2, charts: S.charts() };
"""))
    b64a = ev(js(r"""
const conv = await import('/src/convert.ts');
const snap = await S.getSnapshot();
const buf = await conv.snapshotToXlsx(snap);
let s = ''; const bytes = new Uint8Array(buf);
for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
return btoa(s);
"""))
    out["exportTwoCharts"] = save_b64("charts_two.xlsx", b64a)
    # 解析导出的文件，确认图表还在、标题换了、引用指向新表名
    out["parsedTwo"] = ev(js(r"""
const conv = await import('/src/convert.ts');
const b64 = window.__lastB64 = null;
const win = window;
const raw = atob(%s);
const arr = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
const snap = await conv.xlsxToSnapshot(arr.buffer);
const charts = await (await import('/src/charts.ts')).parseXlsxCharts(arr.buffer, Object.values(snap.sheets));
return { models: charts.models.map(m => ({ title: m.title, kind: m.kind, sheet: m.sheetName })), drawings: charts.drawings.length };
""" % json.dumps(b64a)))
    # 删除其中一张，再导出
    out["deleted"] = ev(js(r"""
const list = window.__SHEETX__.charts();
const del = await S.runTask('chart-delete', { id: list[0].id });
await sleep(700);
return { del, left: S.charts() };
"""))
    b64b = ev(js(r"""
const conv = await import('/src/convert.ts');
const snap = await S.getSnapshot();
const buf = await conv.snapshotToXlsx(snap);
let s = ''; const bytes = new Uint8Array(buf);
for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
return btoa(s);
"""))
    out["exportOneChart"] = save_b64("charts_one.xlsx", b64b)
    out["parsedOne"] = ev(js(r"""
const conv = await import('/src/convert.ts');
const raw = atob(%s);
const arr = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
const snap = await conv.xlsxToSnapshot(arr.buffer);
const charts = await (await import('/src/charts.ts')).parseXlsxCharts(arr.buffer, Object.values(snap.sheets));
return { models: charts.models.map(m => ({ title: m.title, kind: m.kind, sheet: m.sheetName })), drawings: charts.drawings.length, sheets: Object.values(snap.sheets).map(s => s.name) };
""" % json.dumps(b64b)))
    return out


@probe("Q42_formula_eval_consistency")
def _(send, ev):
    body = r"""
const cases = [
  ['=SUM(B2:B6)', {}],
  ['=SUM(B:B)', {}],
  ['=COUNTIF(A:A,"k0")', {}],
  ['=SUMIF(A:A,"k0",B:B)', {}],
  ['=VLOOKUP("k1",A:B,2,FALSE)', {}],
  ['=AVERAGE(B2:B6)', {}],
  ['=MAX(B2:B6)-MIN(B2:B6)', {}],
  ['=INDEX(B2:B6,2)', {}],
  ['=TEXT(1234.5,"#,##0.00")', {}],
  ['=COUNT(A2:A6)', {}],
];
const cells = { 0: { 0: C('键'), 1: C('金额') } };
for (let i = 1; i <= 5; i++) { const k = 'k' + ((i - 1) % 2); cells[i] = { 0: C(k), 1: C(i * 10) }; }
const sh = await load(cells, 'FormulaEval');
const out = [];
for (const [f] of cases) {
  let ev1 = null, evErr = null;
  try { ev1 = await S.runTask('formula-evaluate', { formula: f }); } catch (e) { evErr = String(e && e.message || e); }
  const cell = sh.getRange(20, 3, 1, 1);
  let cellDisp = null; let cellErr = null;
  try { cell.setFormula(f); await sleep(500); cellDisp = cell.getDisplayValue(); } catch (e) { cellErr = String(e && e.message || e); }
  try { cell.setValue(null); } catch (e) { /* ignore */ }
  await sleep(100);
  out.push({ formula: f, task: ev1 ? (ev1.result ?? ev1.value ?? ev1) : null, taskDisplay: ev1 ? (ev1.display ?? null) : null, taskErr: evErr, cellDisplay: cellDisp, cellErr });
}
return out;
"""
    return ev(js(body))


if __name__ == "__main__":
    run(PROBES)
