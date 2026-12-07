#!/usr/bin/env python3
"""公众号文章用截图（SheetPi，新版）。静音、不联网、不调用模型。
运行（sheetpi 目录，dev server 在 5188）：
    .venv/bin/python3 audit-tools/probes/article_shots.py
输出：audit-tools/.work/article-shots/*.png（2 倍，1440×900）
"""
import json, os, sys, threading, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import launch_chrome, dispose, WORK

OUT = WORK / "article-shots"
OUT.mkdir(parents=True, exist_ok=True)
W, H, DPR = 1440, 900, 2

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
  { const wb = S.api.getActiveWorkbook(); const s2 = wb.getSheetByName('区域汇总');
    for (const [c, w] of [[0, 110], [1, 170], [2, 110], [3, 110]]) s2.setColumnWidth(c, w); }
  const sh = S.api.getActiveWorkbook().getActiveSheet();
  for (const [c, w] of [[0, 96], [1, 90], [2, 122], [3, 150], [4, 100], [5, 100]]) sh.setColumnWidth(c, w);
  sh.setActiveRange(sh.getRange(2, 0, 13, 3));
  return true;
})()"""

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
    chrome, sess = launch_chrome("article-shots", window_size=f"{W},{H}", extra_args=("--hide-scrollbars",))
    try:
        sess.send("Emulation.setDeviceMetricsOverride", {"width": W, "height": H, "deviceScaleFactor": DPR, "mobile": False})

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

        def open_settings(tab):
            ev("document.querySelector('button.settings-gear')?.click(); true"); time.sleep(0.7)
            ev(f"[...document.querySelectorAll('.settings-tab')].find(b => b.textContent.trim() === '{tab}')?.click(); true"); time.sleep(0.7)

        def close_settings():
            ev("document.querySelector('.settings-close')?.click(); true"); time.sleep(0.5)

        def reset_theme():
            open_settings("外观")
            ev("[...document.querySelectorAll('.theme-opt')].find(b => b.textContent.includes('浅色'))?.click(); true"); time.sleep(0.4)
            close_settings(); time.sleep(0.3)

        def chat(ask):
            ev("document.querySelector('button[aria-label=\"打开智能侧边栏\"]')?.click(); true"); time.sleep(1.3)
            ev(SEND % json.dumps(ask, ensure_ascii=False)); time.sleep(0.3)
            ev("document.querySelector('.agent-composer .agent-btn.primary')?.click(); true"); time.sleep(2.4)

        # 1) 主界面 + 侧栏问答
        reload(); ev(DEMO); time.sleep(1.0); ev(MOCK_ASK); chat("哪个区域完成率最低？")
        shot("main"); close_sidebar = ev("document.querySelector('.agent-head-actions .agent-icon-btn[title=\"关闭\"]')?.click(); true"); time.sleep(0.6); reset_theme()

        # 2) 语音助手面板（已连接的观感：种假 Key，不联网）
        reload()
        ev(r"""(async () => {
          localStorage.setItem("sheetpi.ai.prefs.v1", JSON.stringify({
            enabled: true, model: "deepseek-flash", permissionMode: "auto", rememberKey: false, nickname: "探针",
            replyStyle: "concise", language: "auto", showToolCalls: true, contextScope: "selection",
            allowWholeSheet: false, keepHistory: false, autoCompact: false, compactPercent: 65, summaryMaxChars: 3000,
            wakeWord: "小派", voiceName: "", voiceRate: 1.2, voicePitch: 0.8, ttsVoice: "tide",
            voiceSensitivity: "standard", maxToolRounds: 30, compactKeep: 10, customInstructions: "", __v: 5
          }));
          const db = await new Promise((res, rej) => { const r = indexedDB.open("sheetpi-secrets", 1);
            r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains("crypto")) r.result.createObjectStore("crypto"); };
            r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
          let ck = await new Promise((res, rej) => { const tx = db.transaction("crypto", "readonly");
            const rq = tx.objectStore("crypto").get("agent-key");
            rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); tx.oncomplete = () => db.close(); });
          if (!ck) {
            ck = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
            const db2 = await new Promise((res, rej) => { const r = indexedDB.open("sheetpi-secrets", 1);
              r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
            await new Promise((res, rej) => { const tx = db2.transaction("crypto", "readwrite");
              tx.objectStore("crypto").put(ck, "agent-key"); tx.oncomplete = () => { db2.close(); res(); }; tx.onerror = () => rej(tx.error); });
          }
          const b64 = (bytes) => { let s = ""; bytes.forEach((b) => { s += String.fromCharCode(b); }); return btoa(s); };
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const buf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, ck, new TextEncoder().encode("sk-article-probe-fake-0000000000"));
          localStorage.setItem("sheetpi.agent.key.v1", JSON.stringify({ v: 1, iv: b64(iv), data: b64(new Uint8Array(buf)), savedAt: Date.now() }));
          return true;
        })()""")
        reload(); ev(DEMO); time.sleep(1.0)
        print("  语音面板已打开:", ev("(async () => { document.querySelector('button[aria-label=\"打开语音助手\"]')?.click(); for (let i = 0; i < 25; i++) { await new Promise(r => setTimeout(r, 200)); if (document.querySelector('.voice-panel')) break; } return !!document.querySelector('.voice-panel'); })()"))
        time.sleep(0.8)
        # 把面板里的占位提示换成一段真实观感的对话（纯 DOM 文本，不触发任何请求）
        ev(r"""(() => {
          const last = document.querySelector('.voice-last');
          if (last) last.textContent = '已按区域汇总销售额，并做好一张柱状图。华东最高，312.5 万。';
          const tips = document.querySelector('.voice-tips');
          if (tips) tips.remove();
          const st = document.querySelector('.voice-status span:nth-child(2)');
          if (st) st.textContent = '空闲';
          const inp = document.querySelector('.voice-input-row input');
          if (inp) inp.placeholder = '说点什么，例如\"按区域汇总销售额\"';
          return true;
        })()""")
        time.sleep(0.4)
        shot("voice")

        # 3) 设置 → 功能显示
        reload(); ev(DEMO); time.sleep(1.0); open_settings("功能显示"); time.sleep(0.5)
        shot("features"); close_settings()

        # 4) 一句话建图：侧栏里真实走一遍「问 → 调任务 → 建出图」（agentMock 给固定工具调用，不联网）
        reload(); ev(DEMO); time.sleep(1.0)
        ev(r"""(() => {
          const S = window.__SHEETPI__; let round = 0;
          S.agentMock = async () => {
            round += 1;
            if (round === 1) return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function',
              function: { name: 'task', arguments: JSON.stringify({ task: 'chart-create', params: { sheet: '区域汇总', range: 'A1:B6', kind: 'bar', title: '各区域销售额', categoryCol: 0, valueCols: [1], axisUnit: '万元' } }) } }] } }] };
            return { choices: [{ message: { role: 'assistant', content: '柱状图已经做好，放在「区域汇总」表的右边。华东最高，312.5 万；华中最低，126.4 万。' } }] };
          };
          return true;
        })()""")
        ev("document.querySelector('button[aria-label=\"打开智能侧边栏\"]')?.click(); true"); time.sleep(1.3)
        ev(SEND % json.dumps("做一张柱状图，比较各区域的销售额", ensure_ascii=False)); time.sleep(0.3)
        ev("document.querySelector('.agent-composer .agent-btn.primary')?.click(); true"); time.sleep(4.5)
        print("  图表已建:", ev("!!document.querySelector('canvas')"))
        # 设置里关掉「显示工具调用过程」→ 工具卡折叠成一行（走真实设置项，不改 DOM）
        open_settings("智能")
        ev("""(() => {
          const lab = [...document.querySelectorAll('label')].find((el) => el.textContent.includes('显示工具调用过程'));
          const box = lab?.querySelector('input[type="checkbox"]') || lab;
          if (box && !lab.textContent.includes('已关')) { box.click(); }
          return !!lab;
        })()""")
        time.sleep(0.5); close_settings(); time.sleep(0.8)
        shot("chart")

        print("截图目录:", OUT)

    finally:
        dispose(sess)


if __name__ == "__main__":
    main()
