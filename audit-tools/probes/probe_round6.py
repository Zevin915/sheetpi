#!/usr/bin/env python3
"""第 6 轮探针 · 公式列在选区内的排序、AI 图表参数、深色主题截图。

运行（在 sheetpi 目录下；需要 dev server 已启动）：
    .venv/bin/python3 audit-tools/probes/probe_round6.py              # 全部
    .venv/bin/python3 audit-tools/probes/probe_round6.py U01_sort_when_formula_column_is_inside_selection U02_ai_chart_params   # 只跑指定探针

说明：
- 探针通过 dev 构建才有的 window.__SHEETPI__ 钩子驱动应用；生产包上不能跑。
- 多数探针会 loadSnapshot 新开标签页（每次 +1 个标签），属正常现象。
- 某些探针用 S.agentMock 注入假模型，不调用真实 API、不消耗额度。
- 结果写入 audit-tools/.work/out/probe_round6/results.json；审计当时的输出见 audit-tools/evidence/results/。
"""
import base64, os, sys, time, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run, js, WORK
SHOTS = WORK / "shots"          # UI 截图输出目录
SHOTS.mkdir(parents=True, exist_ok=True)

@probe("U01_sort_when_formula_column_is_inside_selection")
def _():
    return r"""
const sh = await load({ 0: { 0: C('名'), 1: C('值'), 2: C('十倍') }, 1: { 0: C('b'), 1: C(20), 2: { f: '=Q1!B2*10', v: 200, t: 2 } }, 2: { 0: C('a'), 1: C(10), 2: { f: '=Q1!B3*10', v: 100, t: 2 } } }, 'Q1', { sheetName: 'Q1' });
await sleep(1500);
const beforeSort = { A2: sh.getRange('A2').getDisplayValue(), C2: sh.getRange('C2').getFormula(), C2v: sh.getRange('C2').getDisplayValue(), C3: sh.getRange('C3').getFormula(), C3v: sh.getRange('C3').getDisplayValue() };
sh.setActiveRange(sh.getRange(0, 0, 3, 3)); await sleep(300);
await S.sortSelection('desc'); await sleep(2000);
const s = api.getActiveWorkbook().getActiveSheet();
const afterSort = { A2: s.getRange('A2').getDisplayValue(), B2: s.getRange('B2').getDisplayValue(), C2: s.getRange('C2').getFormula(), C2v: s.getRange('C2').getDisplayValue(), A3: s.getRange('A3').getDisplayValue(), C3: s.getRange('C3').getFormula(), C3v: s.getRange('C3').getDisplayValue() };
const s2 = await load({ 0: { 0: C('名'), 1: C('值'), 2: C('十倍') }, 1: { 0: C('b'), 1: C(20), 2: { f: "='一季度'!B2*10", v: 200, t: 2 } }, 2: { 0: C('a'), 1: C(10), 2: { f: "='一季度'!B3*10", v: 100, t: 2 } } }, 'Q1Ctl2', { sheetName: '一季度' });
await sleep(1500);
s2.setActiveRange(s2.getRange(0, 0, 3, 3)); await sleep(300);
await S.sortSelection('desc'); await sleep(2000);
const c = api.getActiveWorkbook().getActiveSheet();
const control = { A2: c.getRange('A2').getDisplayValue(), C2: c.getRange('C2').getFormula(), C2v: c.getRange('C2').getDisplayValue(), A3: c.getRange('A3').getDisplayValue(), C3: c.getRange('C3').getFormula(), C3v: c.getRange('C3').getDisplayValue() };
return { '表名 Q1（排序前）': beforeSort, '表名 Q1（整表降序后）': afterSort, '对照：表名“一季度”（整表降序后）': control, 期望: 'A2=b/C2=200，A3=a/C3=100，公式引用仍是本行的 B2/B3' };
"""

@probe("U02_ai_chart_params")
def _():
    return r"""
const cells = { 0: { 0: C('区域'), 1: C('省份'), 2: C('销售额') }, 1: { 0: C('华东'), 1: C('上海'), 2: C(100) }, 2: { 0: C('华南'), 1: C('广东'), 2: C(200) }, 3: { 0: C('华北'), 1: C('北京'), 2: C(300) } };
const out = {};
const attempt = async (label, params) => {
  try { const r = await S.runTask('chart-create', { range: 'A1:C4', kind: 'bar', title: label, ...params }); await sleep(300); out[label] = { ok: true, result: r }; }
  catch (e) { out[label] = { ok: false, error: String(e?.message ?? e).slice(0, 120) }; }
  await S.runTask('chart-list', {});
  const list = (await S.runTask('chart-list', {})).charts;
  for (const ch of list) { try { await S.runTask('chart-delete', { id: ch.id }); } catch (e) {} }
};
await load(cells, 'AiChart');
await attempt('不传 valueCols（模型只给了范围和类型）', {});
await attempt('valueCols 传列名（任务目录说“字段用列名”）', { valueCols: ['销售额'] });
await attempt('valueCols 传列字母', { valueCols: ['C'] });
await attempt('valueCols 传 1 基序号 3', { valueCols: [3] });
await attempt('valueCols 传 0 基相对序号 2（代码实际需要的）', { valueCols: [2] });
await attempt('kind=scatter', { kind: 'scatter', valueCols: [2] });
out['最后一张图的画布是否空白'] = (() => { const cv = document.querySelector('.chart-box canvas'); if (!cv) return '无画布'; const ctx = cv.getContext('2d'); const d = ctx.getImageData(0, 0, cv.width, cv.height).data; let colored = 0; for (let i = 0; i < d.length; i += 4) { if (d[i + 3] > 0 && !(d[i] > 245 && d[i + 1] > 245 && d[i + 2] > 245)) colored++; } return { 非白色像素数: colored, 尺寸: cv.width + 'x' + cv.height }; })();
return out;
"""

def u03_dark_theme_shots(send, ev):
    ev(js(r"""
const sh = await load({ 0: { 0: C('项目'), 1: C('金额') }, 1: { 0: C('甲'), 1: C(120000) }, 2: { 0: C('乙'), 1: C(85000) }, 3: { 0: C('丙'), 1: C(230000) } }, 'DarkDoc');
sh.setActiveRange(sh.getRange(0, 0, 4, 2)); await sleep(300);
await S.runTask('chart-create', { range: 'A1:B4', kind: 'bar', title: '深色下的图表', valueCols: [1] });
await sleep(1200);
return true;
"""))
    def shot(name):
        open(f"{SHOTS}/{name}.png", "wb").write(base64.b64decode(send("Page.captureScreenshot", {"format": "png"})["data"]))
    def set_theme(key):
        ev("document.querySelector('button.settings-gear')?.click(); true"); time.sleep(0.5)
        ev("[...document.querySelectorAll('.settings-tab')].find(b => b.textContent === '外观')?.click(); true"); time.sleep(0.3)
        ev(f"[...document.querySelectorAll('.theme-opt')].find(b => b.textContent.includes('{key}'))?.click(); true"); time.sleep(0.3)
        ev("document.querySelector('.settings-close')?.click(); true"); time.sleep(0.9)
    set_theme('深色'); shot("22_dark_main")
    info_dark = ev("(() => ({ theme: document.documentElement.dataset.theme, containerBg: getComputedStyle(document.querySelector('.univer-container')).backgroundColor, titlebarBg: getComputedStyle(document.querySelector('.titlebar')).backgroundColor, chartBox: (() => { const b = document.querySelector('.chart-box'); return b ? getComputedStyle(b).backgroundColor + ' | border ' + getComputedStyle(b).borderColor : null; })() }))()")
    ev("document.querySelector('button[aria-label=\"打开智能侧边栏\"]')?.click(); true"); time.sleep(0.9); shot("23_dark_sidebar")
    ev("document.querySelector('.agent-head-actions .agent-icon-btn[title=\"关闭\"]')?.click(); true"); time.sleep(0.4)
    set_theme('春'); shot("24_spring_main")
    info_spring = ev("(() => ({ theme: document.documentElement.dataset.theme, containerBg: getComputedStyle(document.querySelector('.univer-container')).backgroundColor, titlebarBg: getComputedStyle(document.querySelector('.titlebar')).backgroundColor }))()")
    set_theme('浅色')
    return {"dark": info_dark, "spring": info_spring}

PROBES["U03_dark_theme_shots"] = u03_dark_theme_shots

if __name__ == "__main__":
    run(PROBES)
