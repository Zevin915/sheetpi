#!/usr/bin/env python3
"""第 7 轮探针 · 升序排序（行真的移动）、不传数值列的空图、深色主题选区截图。

运行（在 sheetpi 目录下；需要 dev server 已启动）：
    .venv/bin/python3 audit-tools/probes/probe_round7.py              # 全部
    .venv/bin/python3 audit-tools/probes/probe_round7.py V01_sort_asc_rows_actually_move V02_chart_without_valueCols_blank   # 只跑指定探针

说明：
- 探针通过 dev 构建才有的 window.__SHEETPI__ 钩子驱动应用；生产包上不能跑。
- 多数探针会 loadSnapshot 新开标签页（每次 +1 个标签），属正常现象。
- 某些探针用 S.agentMock 注入假模型，不调用真实 API、不消耗额度。
- 结果写入 audit-tools/.work/out/probe_round7/results.json；审计当时的输出见 audit-tools/evidence/results/。
"""
import base64, os, sys, time, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run, js, WORK
SHOTS = WORK / "shots"          # UI 截图输出目录
SHOTS.mkdir(parents=True, exist_ok=True)
BLUE = "(() => { const cv = document.querySelector('.chart-box canvas'); if (!cv) return -1; const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) { if (d[i + 3] > 200 && Math.abs(d[i] - 68) < 30 && Math.abs(d[i + 1] - 114) < 30 && Math.abs(d[i + 2] - 196) < 30) n++; } return n; })()"   # 图表系列主色（约 #4472C4）的像素数，0 = 空图

@probe("V01_sort_asc_rows_actually_move")
def _():
    return r"""
const mkCells = (f2, f3) => ({ 0: { 0: C('名'), 1: C('值'), 2: C('十倍') }, 1: { 0: C('b'), 1: C(20), 2: { f: f2, v: 200, t: 2 } }, 2: { 0: C('a'), 1: C(10), 2: { f: f3, v: 100, t: 2 } } });
const run = async (cells, name, sheetName) => {
  const sh = await load(cells, name, { sheetName });
  await sleep(1500);
  sh.setActiveRange(sh.getRange(0, 0, 3, 3)); await sleep(300);
  await S.sortSelection('asc'); await sleep(2200);
  const s = api.getActiveWorkbook().getActiveSheet();
  return { A2: s.getRange('A2').getDisplayValue(), B2: s.getRange('B2').getDisplayValue(), C2公式: s.getRange('C2').getFormula(), C2显示: s.getRange('C2').getDisplayValue(), A3: s.getRange('A3').getDisplayValue(), C3公式: s.getRange('C3').getFormula(), C3显示: s.getRange('C3').getDisplayValue() };
};
const q1 = await run(mkCells('=Q1!B2*10', '=Q1!B3*10'), 'SortQ1', 'Q1');
const ctl = await run(mkCells("='一季度'!B2*10", "='一季度'!B3*10"), 'SortCtl', '一季度');
return { '表名 Q1，整表升序后': q1, '对照：表名“一季度”，整表升序后': ctl, 期望: 'A2=a,C2=100；A3=b,C3=200' };
"""

@probe("V02_chart_without_valueCols_blank")
def _():
    return r"""
const cells = { 0: { 0: C('区域'), 1: C('省份'), 2: C('销售额') }, 1: { 0: C('华东'), 1: C('上海'), 2: C(100) }, 2: { 0: C('华南'), 1: C('广东'), 2: C(200) }, 3: { 0: C('华北'), 1: C('北京'), 2: C(300) } };
await load(cells, 'BlankChart');
const r1 = await S.runTask('chart-create', { range: 'A1:C4', kind: 'bar', title: '不传 valueCols' });
await sleep(1500);
const noArg = { result: r1, 系列蓝色像素数: eval(BLUE) };
await S.runTask('chart-delete', { id: r1.id });
const r2 = await S.runTask('chart-create', { range: 'A1:C4', kind: 'bar', title: 'valueCols=[2]', valueCols: [2] });
await sleep(1500);
const withIdx = { result: r2, 系列蓝色像素数: eval(BLUE) };
await S.runTask('chart-delete', { id: r2.id });
return { '不传 valueCols': noArg, 'valueCols=[2]': withIdx };
""".replace("eval(BLUE)", BLUE)

def v03_dark_selection(send, ev):
    ev(js(r"""
const sh = await load({ 0: { 0: C('项目'), 1: C('金额') }, 1: { 0: C('甲'), 1: C(120000) }, 2: { 0: C('乙'), 1: C(85000) }, 3: { 0: C('丙'), 1: C(230000) } }, 'DarkSel');
await sleep(600);
return true;
"""))
    def shot(name):
        open(f"{SHOTS}/{name}.png", "wb").write(base64.b64decode(send("Page.captureScreenshot", {"format": "png"})["data"]))
    ev("document.querySelector('button.settings-gear')?.click(); true"); time.sleep(0.5)
    ev("[...document.querySelectorAll('.settings-tab')].find(b => b.textContent === '外观')?.click(); true"); time.sleep(0.3)
    ev("[...document.querySelectorAll('.theme-opt')].find(b => b.textContent.includes('深色'))?.click(); true"); time.sleep(0.3)
    ev("document.querySelector('.settings-close')?.click(); true"); time.sleep(0.9)
    ev("(()=>{const s=window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet(); s.setActiveRange(s.getRange(8,4)); return true;})()"); time.sleep(1.6)
    shot("25_dark_unselected")
    ev("(()=>{const s=window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet(); s.setActiveRange(s.getRange(0,0,4,2)); return true;})()"); time.sleep(1.6)
    shot("26_dark_selected")
    ev("document.querySelector('button.settings-gear')?.click(); true"); time.sleep(0.5)
    ev("[...document.querySelectorAll('.settings-tab')].find(b => b.textContent === '外观')?.click(); true"); time.sleep(0.3)
    ev("[...document.querySelectorAll('.theme-opt')].find(b => b.textContent.includes('浅色'))?.click(); true"); time.sleep(0.3)
    ev("document.querySelector('.settings-close')?.click(); true")
    return {"shots": ["25_dark_unselected", "26_dark_selected"]}

PROBES["V03_dark_selection_shots"] = v03_dark_selection

if __name__ == "__main__":
    run(PROBES)
