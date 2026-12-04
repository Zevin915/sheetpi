#!/usr/bin/env python3
"""官网（sheetpi.com）介绍页用的界面截图。静音，不联网，不调用模型。

运行（sheetpi 目录下，dev server 已启动）：
    .venv/bin/python3 audit-tools/probes/site_shots.py            # 全部
    SITE_SHOTS_ONLY=main-light,chart-light .venv/bin/python3 …   # 只截指定的
输出：audit-tools/.work/site-shots/*.png（2 倍清晰度，1440×900）

和 shots.py 的区别：窗口更大、2 倍像素密度。每个场景都先重新加载页面（所有标签、主题、侧栏状态清零），
避免上一张图的状态带进下一张；侧栏对话用 agentMock 注入固定回复（不弹确认卡、不显示“未连接”）。

注意：不要在这个脚本里关闭有改动的标签——应用用浏览器原生 confirm() 做关闭确认，会卡住整个页面。
所以每个场景都是「重新加载 → 载入一份样例 → 截图」，从不关标签。
"""
import json, os, sys, threading, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import launch_chrome, dispose, WORK

OUT = WORK / "site-shots"
OUT.mkdir(parents=True, exist_ok=True)
W, H, DPR = 1440, 900, 2

ONLY = [x for x in os.environ.get("SITE_SHOTS_ONLY", "").split(",") if x]

DEMO = r"""(async () => {
  const S = window.__SHEETPI__; const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const N = (v, s) => ({ v, t: 2, ...(s ? { s } : {}) }), T = (v, s) => ({ v, t: 1, ...(s ? { s } : {}) });
  const cats = ['华东', '华南', '华北', '西南', '华中'];
  const prov = ['上海', '广东', '北京', '四川', '湖北', '江苏', '浙江', '山东'];
  const owner = ['张伟', '李娜', '王强', '刘敏'];
  const rows = [
    { 0: T('区域销售月报（2026 年 1 月）', 't') },
    { 0: T('区域', 'h'), 1: T('省份', 'h'), 2: T('日期', 'h'), 3: T('销售额', 'h'), 4: T('完成率', 'h'), 5: T('负责人', 'h') },
  ];
  for (let i = 0; i < 60; i++) {
    rows.push({ 0: T(cats[i % 5]), 1: T(prov[i % 8]), 2: N(46023 + ((i * 7) % 31), 'd'),
      3: N(68000 + ((i * 79019) % 260000), 'n'), 4: N(Math.round((0.58 + ((i * 37) % 40) / 100) * 100) / 100, 'p'), 5: T(owner[i % 4]) });
  }
  const snap = { id: 'demo', name: 'demo', sheetOrder: ['s1', 's2'],
    styles: { d: { n: { pattern: 'yyyy-mm-dd' } }, n: { n: { pattern: '#,##0.00' } }, p: { n: { pattern: '0.0%' } },
      h: { bl: 1, bg: { rgb: '#1f2937' }, cl: { rgb: '#ffffff' } }, t: { bl: 1, fs: 14 } },
    sheets: {
      s1: { id: 's1', name: '销售明细', rowCount: 200, columnCount: 12, cellData: rows,
        mergeData: [{ startRow: 0, startColumn: 0, endRow: 0, endColumn: 5 }], freeze: { xSplit: 0, ySplit: 2, startRow: 2, startColumn: 0 } },
      s2: { id: 's2', name: '区域汇总', rowCount: 200, columnCount: 12, cellData: {
        0: { 0: T('区域', 'h'), 1: T('销售额', 'h'), 2: T('完成率', 'h'), 3: T('负责人', 'h') },
        1: { 0: T('华东'), 1: N(3125400, 'n'), 2: N(0.96, 'p'), 3: T('张伟') },
        2: { 0: T('华南'), 1: N(2863700, 'n'), 2: N(0.91, 'p'), 3: T('李娜') },
        3: { 0: T('华北'), 1: N(2418900, 'n'), 2: N(0.84, 'p'), 3: T('王强') },
        4: { 0: T('西南'), 1: N(1486200, 'n'), 2: N(0.72, 'p'), 3: T('刘敏') },
        5: { 0: T('华中'), 1: N(1263900, 'n'), 2: N(0.68, 'p'), 3: T('张伟') } },
        freeze: { xSplit: 0, ySplit: 1, startRow: 1, startColumn: 0 } } } };
  await S.loadSnapshot(snap, '区域销售月报.xlsx', null); await sleep(1200);
  const sh = S.api.getActiveWorkbook().getActiveSheet();
  for (const [c, w] of [[0, 96], [1, 90], [2, 122], [3, 150], [4, 100], [5, 100]]) sh.setColumnWidth(c, w);
  sh.setActiveRange(sh.getRange(2, 0, 13, 3));
  return true;
})()"""

# 侧栏里注入的固定对话（问答类，不建表、不触发任何真实任务）
MOCK_ASK = r"""(() => {
  const S = window.__SHEETPI__;
  const md = [
    '**华中**完成率最低，68.0%，比目标低 32 个百分点。',
    '',
    '| 区域 | 销售额 | 完成率 |',
    '| --- | ---: | ---: |',
    '| 华东 | 3,125,400 | 96.0% |',
    '| 华南 | 2,863,700 | 91.0% |',
    '| 华北 | 2,418,900 | 84.0% |',
    '| 西南 | 1,486,200 | 72.0% |',
    '| **华中** | **1,263,900** | **68.0%** |',
    '',
    '西南也偏低。两块合计占销售额 24.4%，建议先看这两块的在途订单。',
  ].join('\n');
  S.agentMock = async () => ({ choices: [{ message: { role: 'assistant', content: md } }] });
  return true;
})()"""

SEND = r"""(() => {
  const ta = document.querySelector('.agent-inputbox textarea');
  if (!ta) return 'no textarea';
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  set.call(ta, %s); ta.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()"""


def main():
    chrome, sess = launch_chrome("site-shots", window_size=f"{W},{H}", extra_args=("--hide-scrollbars",))
    try:
        sess.send("Emulation.setDeviceMetricsOverride", {"width": W, "height": H, "deviceScaleFactor": DPR, "mobile": False})
        # 兜底：万一弹出浏览器原生 confirm / alert，自动同意。必须另起线程回包——harness 的 send() 在等响应的
        # 循环里才处理事件，而回包本身又是一次 send()，在同一线程里会嵌套卡死。
        def on_event(m):
            if m.get("method") == "Page.javascriptDialogOpening":
                threading.Thread(target=lambda: sess.send("Page.handleJavaScriptDialog", {"accept": True}), daemon=True).start()
        sess.on_event = on_event

        def reload():
            sess.on_event = None
            ok = sess.open_app()
            sess.on_event = on_event
            if not ok:
                print("页面未就绪：确认 dev server 在运行"); sys.exit(2)
            time.sleep(1.2)

        ev = sess.ev

        def shot(name):
            sess.shot(OUT / f"{name}.png"); print("shot:", name)

        def want(name):
            return not ONLY or name in ONLY

        def close_sidebar():
            ev("document.querySelector('.agent-head-actions .agent-icon-btn[title=\"关闭\"]')?.click(); true"); time.sleep(0.6)

        def open_settings(tab):
            ev("document.querySelector('button.settings-gear')?.click(); true"); time.sleep(0.7)
            ev(f"[...document.querySelectorAll('.settings-tab')].find(b => b.textContent.trim() === '{tab}')?.click(); true"); time.sleep(0.7)

        def close_settings():
            ev("document.querySelector('.settings-close')?.click(); true"); time.sleep(0.5)

        def set_theme(key):
            open_settings("外观")
            ev(f"[...document.querySelectorAll('.theme-opt')].find(b => b.textContent.includes('{key}'))?.click(); true"); time.sleep(0.5)
            close_settings(); time.sleep(1.2)

        def reset_theme():
            open_settings("外观")
            ev(f"[...document.querySelectorAll('.theme-opt')].find(b => b.textContent.includes('浅色'))?.click(); true"); time.sleep(0.4)
            close_settings(); time.sleep(0.3)

        def chat(ask):
            ev("document.querySelector('button[aria-label=\"打开智能侧边栏\"]')?.click(); true"); time.sleep(1.3)
            ev(SEND % json.dumps(ask, ensure_ascii=False)); time.sleep(0.3)
            ev("document.querySelector('.agent-composer .agent-btn.primary')?.click(); true"); time.sleep(2.4)
            print("   侧栏表格已渲染:", ev("!!document.querySelector('.agent-msg.assistant .md table')"))

        # 1) 浅色 · 主界面 + 侧栏问答
        if want("main-light"):
            reload(); ev(DEMO); time.sleep(1.0); ev(MOCK_ASK); chat("哪个区域完成率最低？")
            shot("main-light"); close_sidebar(); reset_theme()

        # 2) 浅色 · 整幅表格
        if want("sheet-light"):
            reload(); reset_theme(); ev(DEMO); time.sleep(1.0)
            ev("(()=>{const s=window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet(); s.setActiveRange(s.getRange(2,3,13,3)); return true;})()"); time.sleep(0.6)
            shot("sheet-light")

        # 3) 浅色 · 图表（在「区域汇总」表上建：5 个分类，柱子高低分明）
        if want("chart-light"):
            reload(); reset_theme(); ev(DEMO); time.sleep(1.0)
            ev("(async () => { const S = window.__SHEETPI__, wb = S.api.getActiveWorkbook(); wb.setActiveSheet(wb.getSheetByName('区域汇总')); await new Promise(r => setTimeout(r, 500)); await S.runTask('chart-create', { range: '区域汇总!A1:C6', kind: 'bar', title: '各区域销售额', valueCols: [1] }); return true; })()"); time.sleep(2.6)
            shot("chart-light")

        # 4) 深色 · 主界面 + 侧栏问答
        if want("main-dark"):
            reload(); ev(DEMO); time.sleep(1.0); set_theme("深色"); ev(MOCK_ASK); chat("哪个区域完成率最低？")
            shot("main-dark"); close_sidebar(); reset_theme()

        # 5) 春 · 主界面
        if want("main-spring"):
            reload(); ev(DEMO); time.sleep(1.0); set_theme("春")
            ev("(()=>{const s=window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet(); s.setActiveRange(s.getRange(2,0,13,3)); return true;})()"); time.sleep(0.8)
            shot("main-spring"); reset_theme()

        # 6) 设置 → 功能显示
        if want("settings-features"):
            reload(); reset_theme(); ev(DEMO); time.sleep(1.0); open_settings("功能显示"); time.sleep(0.4)
            shot("settings-features"); close_settings()

        # 7) 设置 → 外观
        if want("settings-appearance"):
            reload(); reset_theme(); ev(DEMO); time.sleep(1.0); open_settings("外观"); time.sleep(0.4)
            shot("settings-appearance"); close_settings()

        # 8) 图表弹窗
        if want("chart-modal"):
            reload(); reset_theme(); ev(DEMO); time.sleep(1.0)
            ev("(async () => { const wb = window.__SHEETPI__.api.getActiveWorkbook(); wb.setActiveSheet(wb.getSheetByName('区域汇总')); await new Promise(r => setTimeout(r, 500)); const s = wb.getActiveSheet(); s.setActiveRange(s.getRange(0,0,5,2)); return true; })()"); time.sleep(0.6)
            ev("[...document.querySelectorAll('button')].find(b => b.title.startsWith('插入图表'))?.click(); true"); time.sleep(2.2)
            shot("chart-modal")

        print("截图目录:", OUT)
    finally:
        dispose(sess)


if __name__ == "__main__":
    main()
