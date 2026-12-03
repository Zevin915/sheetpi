#!/usr/bin/env python3
"""第 5 轮探针 · 状态栏双求和、图表向导表头识别、表名像单元格引用时的排序。

运行（在 sheetpi 目录下；需要 dev server 已启动）：
    .venv/bin/python3 audit-tools/probes/probe_round5.py              # 全部
    .venv/bin/python3 audit-tools/probes/probe_round5.py T01_status_bar_two_sums T02_chart_wizard_header_detection_with_date_column   # 只跑指定探针

说明：
- 探针通过 dev 构建才有的 window.__SHEETPI__ 钩子驱动应用；生产包上不能跑。
- 多数探针会 loadSnapshot 新开标签页（每次 +1 个标签），属正常现象。
- 某些探针用 S.agentMock 注入假模型，不调用真实 API、不消耗额度。
- 结果写入 audit-tools/.work/out/probe_round5/results.json；审计当时的输出见 audit-tools/evidence/results/。
"""
import base64, os, sys, time, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run, js, WORK
SHOTS = WORK / "shots"          # UI 截图输出目录
SHOTS.mkdir(parents=True, exist_ok=True)

@probe("T01_status_bar_two_sums")
def _():
    return r"""
const sh = await load({ 0: { 0: C('日期'), 1: C('金额') }, 1: { 0: C(45292.3333, { s: 'd' }), 1: C(100) }, 2: { 0: C(45293.3333, { s: 'd' }), 1: C(200) }, 3: { 0: C(45294.3333, { s: 'd' }), 1: C(300) } }, 'SumBar', { styles: { d: { n: { pattern: 'yyyy-mm-dd' } } } });
sh.setActiveRange(sh.getRange(1, 0, 3, 2)); await sleep(2200);
const footer = document.querySelector('.univer-container footer');
const spans = [...footer.querySelectorAll('span')].filter(sp => /求和|计数|平均|最小|最大/.test(sp.textContent)).map(sp => ({ text: sp.textContent.trim(), children: sp.children.length, display: getComputedStyle(sp).display, hiddenBySheetPi: sp.getAttribute('data-sheetpi-sum') }));
const pill = document.querySelector('.footer-sum');
const pillParentText = pill?.parentElement?.textContent?.trim().slice(0, 80);
return { nativeStatSpans: spans, pillText: pill?.textContent?.trim() ?? null, pillClass: pill?.className ?? null, pillParentKind: pill ? (pill.parentElement?.querySelector('input, [class*=zoom], [class*=slider]') ? '缩放区' : '统计区') : null, pillParentText, footerText: footer.textContent.replace(/\s+/g, ' ').trim().slice(0, 140) };
"""

@probe("T02_chart_wizard_header_detection_with_date_column")
def _():
    return r"""
const sh = await load({ 0: { 0: C('区域'), 1: C('日期'), 2: C('销售额') }, 1: { 0: C('华东'), 1: C(45292.3333, { s: 'd' }), 2: C(100) }, 2: { 0: C('华南'), 1: C(45293.3333, { s: 'd' }), 2: C(200) }, 3: { 0: C('华北'), 1: C(45294.3333, { s: 'd' }), 2: C(300) } }, 'ChartHdr', { styles: { d: { n: { pattern: 'yyyy-mm-dd' } } } });
const out = {};
for (const [label, cells, styles] of [
  ['含日期(数值)列的表', { 0: { 0: C('区域'), 1: C('日期'), 2: C('销售额') }, 1: { 0: C('华东'), 1: C(45292.3333, { s: 'd' }), 2: C(100) }, 2: { 0: C('华南'), 1: C(45293.3333, { s: 'd' }), 2: C(200) } }, { d: { n: { pattern: 'yyyy-mm-dd' } } }],
  ['不含日期列的表（对照）', { 0: { 0: C('区域'), 1: C('省份'), 2: C('销售额') }, 1: { 0: C('华东'), 1: C('上海'), 2: C(100) }, 2: { 0: C('华南'), 1: C('广东'), 2: C(200) } }, {}],
]) {
  const s = await load(cells, 'CH' + Math.random().toString(36).slice(2, 5), { styles });
  s.setActiveRange(s.getRange(0, 0, 3, 3)); await sleep(300);
  [...document.querySelectorAll('button')].find(b => b.title.startsWith('插入图表'))?.click(); await sleep(700);
  out[label] = { rangeText: document.querySelector('.chart-range-row input')?.value, fieldChips: [...document.querySelectorAll('.chart-field-chip')].map(b => b.textContent.trim() + (b.classList.contains('on') ? ' [选中]' : '')) };
  document.querySelector('.chart-modal')?.closest('.modal-mask')?.click(); await sleep(300);
}
out.note = '表头行应被识别为表头：字段名应为 区域/日期/销售额，而不是把第一行数据当成字段名';
return out;
"""

@probe("T03_sort_sheet_named_like_cell_ref")
def _():
    return r"""
const sh = await load({ 0: { 0: C('名'), 1: C('值'), 2: C('十倍') }, 1: { 0: C('b'), 1: C(20), 2: { f: '=Q1!B2*10', v: 200, t: 2 } }, 2: { 0: C('a'), 1: C(10), 2: { f: '=Q1!B3*10', v: 100, t: 2 } } }, 'Q1', { sheetName: 'Q1' });
await sleep(1500);
const beforeSort = { C2: sh.getRange('C2').getFormula(), C2v: sh.getRange('C2').getDisplayValue(), C3: sh.getRange('C3').getFormula(), C3v: sh.getRange('C3').getDisplayValue() };
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(300);
await S.sortSelection('desc'); await sleep(2000);
const s = api.getActiveWorkbook().getActiveSheet();
const afterSort = { A2: s.getRange('A2').getDisplayValue(), A3: s.getRange('A3').getDisplayValue(), C2: s.getRange('C2').getFormula(), C2v: s.getRange('C2').getDisplayValue(), C3: s.getRange('C3').getFormula(), C3v: s.getRange('C3').getDisplayValue() };
// 对照：同样的数据、表名换成不像单元格引用的名字
const s2 = await load({ 0: { 0: C('名'), 1: C('值'), 2: C('十倍') }, 1: { 0: C('b'), 1: C(20), 2: { f: "='一季度'!B2*10", v: 200, t: 2 } }, 2: { 0: C('a'), 1: C(10), 2: { f: "='一季度'!B3*10", v: 100, t: 2 } } }, 'Q1Ctl', { sheetName: '一季度' });
await sleep(1500);
s2.setActiveRange(s2.getRange(0, 0, 3, 2)); await sleep(300);
await S.sortSelection('desc'); await sleep(2000);
const c = api.getActiveWorkbook().getActiveSheet();
const control = { A2: c.getRange('A2').getDisplayValue(), C2: c.getRange('C2').getFormula(), C2v: c.getRange('C2').getDisplayValue(), C3: c.getRange('C3').getFormula(), C3v: c.getRange('C3').getDisplayValue() };
return { 表名Q1: { beforeSort, afterSort, 期望: 'A2=b,C2=200；A3=a,C3=100' }, 对照_表名一季度: { afterSort: control, 期望: 'A2=b,C2=200；A3=a,C3=100' } };
"""

def t04_dark_theme_shots(send, ev):
    ev(js(r"""
const sh = await load({ 0: { 0: C('项目'), 1: C('金额') }, 1: { 0: C('甲'), 1: C(120000) }, 2: { 0: C('乙'), 1: C(85000) }, 3: { 0: C('丙'), 1: C(230000) } }, 'DarkDoc');
sh.setActiveRange(sh.getRange(0, 0, 4, 2)); await sleep(300);
await S.runTask('chart-create', { range: 'A1:B4', kind: 'bar', title: '深色下的图表', valueCols: [1] });
await sleep(1200);
return true;
"""))
    def shot(name):
        open(f"{SHOTS}/{name}.png", "wb").write(base64.b64decode(send("Page.captureScreenshot", {"format": "png"})["data"]))
    ev("document.querySelector('button.settings-gear')?.click(); true"); time.sleep(0.6)
    ev("[...document.querySelectorAll('.settings-tab')].find(b => b.textContent === '外观')?.click(); true"); time.sleep(0.4)
    ev("[...document.querySelectorAll('.theme-opt')].find(b => b.textContent.includes('深色'))?.click(); true"); time.sleep(0.8)
    shot("21_dark_settings")
    ev("document.querySelector('.settings-close')?.click(); true"); time.sleep(0.8); shot("22_dark_main")
    ev("document.querySelector('button[aria-label=\"打开智能侧边栏\"]')?.click(); true"); time.sleep(0.9); shot("23_dark_sidebar")
    ev("document.querySelector('.agent-head-actions .agent-icon-btn[title=\"关闭\"]')?.click(); true"); time.sleep(0.4)
    ev("document.querySelector('button.settings-gear')?.click(); true"); time.sleep(0.5)
    ev("[...document.querySelectorAll('.settings-tab')].find(b => b.textContent === '外观')?.click(); true"); time.sleep(0.3)
    ev("[...document.querySelectorAll('.theme-opt')].find(b => b.textContent.includes('春'))?.click(); true"); time.sleep(0.3)
    ev("document.querySelector('.settings-close')?.click(); true"); time.sleep(0.8); shot("24_spring_main")
    info = ev("(() => ({ theme: document.documentElement.dataset.theme, canvasBg: getComputedStyle(document.querySelector('.univer-container')).backgroundColor, titlebarBg: getComputedStyle(document.querySelector('.titlebar')).backgroundColor, chartBoxBg: (() => { const b = document.querySelector('.chart-box'); return b ? getComputedStyle(b).backgroundColor + ' / border ' + getComputedStyle(b).borderColor : null; })() }))()")
    ev("document.querySelector('button.settings-gear')?.click(); true"); time.sleep(0.5)
    ev("[...document.querySelectorAll('.settings-tab')].find(b => b.textContent === '外观')?.click(); true"); time.sleep(0.3)
    ev("[...document.querySelectorAll('.theme-opt')].find(b => b.textContent.includes('浅色'))?.click(); true"); time.sleep(0.3)
    ev("document.querySelector('.settings-close')?.click(); true")
    return {"springThemeComputed": info}

PROBES["T04_dark_theme_shots"] = t04_dark_theme_shots

if __name__ == "__main__":
    run(PROBES)
