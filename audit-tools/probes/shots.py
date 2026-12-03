#!/usr/bin/env python3
"""UI 走查截图（静音；不打开语音助手面板）。

运行（sheetpi 目录下，dev server 已启动）：
    .venv/bin/python3 audit-tools/probes/shots.py
输出：audit-tools/.work/shots/*.png

加载一份有代表性的样例（表头、日期、金额、百分比、合并标题、冻结、图表），依次截取：
主界面 / 数据工具弹层 / 智能侧栏 / 设置（功能显示·智能·通用）/ 图表弹窗 / 汇总表弹窗 / 帮助中心 /
最小窗口宽度 960 / 多标签 / 深色主题（主界面、侧栏）/ 春季主题，并打印工具栏与标签栏的溢出数据。
"""
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import launch_chrome, dispose, WORK

SHOTS = WORK / "shots"
SHOTS.mkdir(parents=True, exist_ok=True)

SAMPLE = r"""(async () => {
  const S = window.__SHEETPI__; const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const N = (v, s) => ({ v, t: 2, ...(s ? { s } : {}) }), T = (v, s) => ({ v, t: 1, ...(s ? { s } : {}) });
  const cats = ['华东', '华南', '华北', '西南', '华中'];
  const rows = [
    { 0: T('区域销售月报（2026 年 1 月）', 't') },
    { 0: T('区域', 'h'), 1: T('省份', 'h'), 2: T('日期', 'h'), 3: T('销售额', 'h'), 4: T('完成率', 'h'), 5: T('负责人', 'h'), 6: T('备注', 'h') },
  ];
  const prov = ['上海', '广东', '北京', '四川', '湖北', '江苏', '浙江', '山东'];
  for (let i = 0; i < 18; i++) {
    rows.push({ 0: T(cats[i % 5]), 1: T(prov[i % 8]), 2: N(45292.3333 + i, 'd'), 3: N(120000 + i * 35750, 'n'),
      4: N(0.62 + i * 0.017, 'p'), 5: T(['张伟', '李娜', '王强', '刘敏'][i % 4]), 6: T(i % 3 === 0 ? '重点客户' : '') });
  }
  const snap = { id: 'demo', name: 'demo', sheetOrder: ['s1'],
    styles: { d: { n: { pattern: 'yyyy-mm-dd' } }, n: { n: { pattern: '#,##0.00' } }, p: { n: { pattern: '0.0%' } },
      h: { bl: 1, bg: { rgb: '#1f2937' }, cl: { rgb: '#ffffff' } }, t: { bl: 1, fs: 14 } },
    sheets: { s1: { id: 's1', name: '销售明细', rowCount: 200, columnCount: 12, cellData: rows,
      mergeData: [{ startRow: 0, startColumn: 0, endRow: 0, endColumn: 6 }], freeze: { xSplit: 0, ySplit: 2, startRow: 2, startColumn: 0 } } } };
  await S.loadSnapshot(snap, '区域销售月报.xlsx', null); await sleep(1200);
  const sh = S.api.getActiveWorkbook().getActiveSheet();
  for (const [c, w] of [[0, 120], [1, 90], [2, 120], [3, 130], [4, 90], [5, 90], [6, 120]]) sh.setColumnWidth(c, w);
  sh.setActiveRange(sh.getRange(2, 0, 5, 4));
  // 用 0 基相对列号指定数值列（传列名/列字母会失败，见 probe_round6 U02）
  await S.runTask('chart-create', { range: 'A2:D9', kind: 'bar', title: '各省销售额', valueCols: [2] });
  await sleep(1200);
  return true;
})()"""


def main():
    chrome, sess = launch_chrome("shots", window_size="1280,800", extra_args=("--hide-scrollbars",))
    try:
        sess.send("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 800, "deviceScaleFactor": 1, "mobile": False})
        if not sess.open_app():
            print("页面未就绪：确认 dev server 在运行"); sys.exit(2)
        time.sleep(1.5)
        ev = sess.ev

        def shot(name):
            sess.shot(SHOTS / f"{name}.png"); print("shot:", name)

        def click(sel_js):
            ev(f"({sel_js})?.click(); true")

        def theme(key):
            click("document.querySelector('button.settings-gear')"); time.sleep(0.5)
            ev("[...document.querySelectorAll('.settings-tab')].find(b => b.textContent === '外观')?.click(); true"); time.sleep(0.3)
            ev(f"[...document.querySelectorAll('.theme-opt')].find(b => b.textContent.includes('{key}'))?.click(); true"); time.sleep(0.3)
            click("document.querySelector('.settings-close')"); time.sleep(0.9)

        ev(SAMPLE); time.sleep(1.0)
        shot("01_main")
        ev("[...document.querySelectorAll('button')].find(b => b.title.startsWith('数据工具'))?.dispatchEvent(new MouseEvent('mouseover', {bubbles:true, cancelable:true, view:window})); true")
        time.sleep(0.5); shot("02_popover_datatools")
        ev("document.body.dispatchEvent(new MouseEvent('mousedown', {bubbles:true})); true"); time.sleep(0.4)
        click("document.querySelector('button[aria-label=\"打开智能侧边栏\"]')"); time.sleep(0.9); shot("03_agent_sidebar")
        ev("""(()=>{const ta=document.querySelector('.agent-inputbox textarea'); const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; set.call(ta,'汇总 @'); ta.dispatchEvent(new Event('input',{bubbles:true})); return true;})()""")
        time.sleep(0.5); shot("04_agent_suggest")
        click("document.querySelector('.agent-head-actions .agent-icon-btn[title=\"关闭\"]')"); time.sleep(0.4)
        click("document.querySelector('button.settings-gear')"); time.sleep(0.6); shot("05_settings_features")
        ev("[...document.querySelectorAll('.settings-tab')].find(b => b.textContent === '智能')?.click(); true"); time.sleep(0.6); shot("06_settings_ai")
        ev("[...document.querySelectorAll('.settings-tab')].find(b => b.textContent === '通用')?.click(); true"); time.sleep(0.4); shot("07_settings_general")
        click("document.querySelector('.settings-close')"); time.sleep(0.4)
        ev("(()=>{const s=window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet(); s.setActiveRange(s.getRange(0,0,8,4)); return true;})()"); time.sleep(0.4)
        ev("[...document.querySelectorAll('button')].find(b => b.title.startsWith('插入图表'))?.click(); true"); time.sleep(0.9); shot("08_chart_modal")
        click("document.querySelector('.chart-modal')?.closest('.modal-mask')"); time.sleep(0.4)
        ev("(()=>{const s=window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet(); s.setActiveRange(s.getRange(0,0,8,4)); return true;})()"); time.sleep(0.4)
        ev("[...document.querySelectorAll('button')].find(b => b.title.startsWith('汇总表'))?.click(); true"); time.sleep(0.8); shot("09_summary_modal")
        click("document.querySelector('.summary-modal')?.closest('.modal-mask')"); time.sleep(0.4)
        click("document.querySelector('.help-btn')"); time.sleep(0.7); shot("10_help")
        click("document.querySelector('.help-modal')?.closest('.modal-mask')"); time.sleep(0.4)
        # 最小窗口（Tauri 配置的 minWidth/minHeight）
        sess.send("Emulation.setDeviceMetricsOverride", {"width": 960, "height": 600, "deviceScaleFactor": 1, "mobile": False}); time.sleep(1.2)
        shot("13_min_width_960")
        metrics_min = ev(METRICS)
        sess.send("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 800, "deviceScaleFactor": 1, "mobile": False}); time.sleep(0.6)
        # 多标签
        ev(r"""(async () => { const S = window.__SHEETPI__; for (const n of ['2026年1月财务报表汇总.xlsx','客户回款跟踪表-最终版.xlsx','库存盘点表.xlsx','预算执行情况分析.xlsx']) { const id = 'x' + Math.random().toString(36).slice(2,7); await S.loadSnapshot({ id, name: id, sheetOrder: [id], styles: {}, sheets: { [id]: { id, name: 'Sheet1', rowCount: 100, columnCount: 20, cellData: { 0: { 0: { v: n, t: 1 } } }, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } } } }, n, null); await new Promise(r => setTimeout(r, 500)); } return true; })()""")
        time.sleep(0.8); shot("14_many_tabs")
        # 深色 / 春季（必须通过设置界面切换：直接改 localStorage 不会实时生效）；先切回样例文档
        ev("(async () => { const S = window.__SHEETPI__; const d = S.docs().find(x => x.name === '区域销售月报.xlsx'); if (d) await S.switchDoc(d.key); return true; })()")
        time.sleep(1.0)
        theme('深色'); shot("22_dark_main")
        click("document.querySelector('button[aria-label=\"打开智能侧边栏\"]')"); time.sleep(0.9); shot("23_dark_sidebar")
        click("document.querySelector('.agent-head-actions .agent-icon-btn[title=\"关闭\"]')"); time.sleep(0.4)
        theme('春'); shot("24_spring_main")
        theme('浅色')
        print("布局数据 @1280:", json.dumps(ev(METRICS), ensure_ascii=False))
        print("布局数据 @960 :", json.dumps(metrics_min, ensure_ascii=False))
        print("截图目录:", SHOTS)
    finally:
        dispose(sess)


METRICS = """(() => { const r = (el) => el ? { 可视宽: el.clientWidth, 内容宽: el.scrollWidth, 溢出: el.scrollWidth - el.clientWidth } : null;
  return { 工具栏: r(document.querySelector('.actionbar')), 标题栏: r(document.querySelector('.titlebar')), 标签容器: r(document.querySelector('.doc-tabs')), 标签数: document.querySelectorAll('.doc-tab').length }; })()"""

if __name__ == "__main__":
    main()
