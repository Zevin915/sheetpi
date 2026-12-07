#!/usr/bin/env python3
"""SheetPi 演示视频帧采集：CDP screencast 连拍 → PNG 帧序列（静音、不联网、无真实模型）。

用法（sheetpi 目录，dev server 在 5188）：
    .venv/bin/python3 audit-tools/probes/demo_capture.py
输出：audit-tools/.work/demo-frames/*.png（1280×800 @ ~20fps）

脚本驱动一段真实交互序列（打字 → 发送 → 建图 → 语音面板播报式呈现），
模型回复与工具调用走 agentMock 固定脚本，无网络请求。
"""
import base64, json, sys, threading, time
sys.path.insert(0, __import__("os").path.dirname(__import__("os").path.abspath(__file__)))
from harness import launch_chrome, dispose, WORK

OUT = WORK / "demo-frames"
OUT.mkdir(parents=True, exist_ok=True)
W, H, DPR = 1280, 800, 2
FPS_CAP = 0.04  # 最小帧间隔（秒）≈ 25fps 上限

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

# 三轮 mock：①建图 ②追问 ③结束语
MOCK_FLOW = r"""(() => {
  const S = window.__SHEETPI__; let round = 0;
  S.agentMock = async () => {
    round += 1;
    if (round === 1) return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function',
      function: { name: 'task', arguments: JSON.stringify({ task: 'chart-create', params: { sheet: '区域汇总', range: 'A1:B6', kind: 'bar', title: '各区域销售额', categoryCol: 0, valueCols: [1], axisUnit: '万元' } }) } }] } }] };
    if (round === 2) return { choices: [{ message: { role: 'assistant', content: '柱状图已经做好，放在「区域汇总」表的右边。华东最高，312.5 万；华中最低，126.4 万。' } }] };
    return { choices: [{ message: { role: 'assistant', content: '这张表我先整理到这里。要继续做汇总、筛选，或者换一种图，直接说。' } }] };
  };
  return true;
})()"""


def main():
    chrome, sess = launch_chrome("demo-capture", window_size=f"{W},{H}", extra_args=("--hide-scrollbars",))
    frames = []
    stop_flag = threading.Event()

    try:
        sess.send("Emulation.setDeviceMetricsOverride", {"width": W, "height": H, "deviceScaleFactor": DPR, "mobile": False})

        def on_event(m):
            if m.get("method") == "Page.javascriptDialogOpening":
                threading.Thread(target=lambda: sess.send("Page.handleJavaScriptDialog", {"accept": True}), daemon=True).start()
        sess.on_event = on_event

        pass  # 帧采集在主线程做；场景驱动放独立线程（ws 不能跨线程并发用）

        ws_lock = threading.Lock()

        def locked_send(method, params=None):
            with ws_lock:
                return sess.send(method, params)

        def reload():
            sess.on_event = None
            ok = sess.open_app()
            sess.on_event = on_event
            if not ok:
                print("页面未就绪：确认 dev server 在运行"); sys.exit(2)
            time.sleep(1.2)

        def ev(expr):
            try:
                with ws_lock:
                    return sess.ev(expr)
            except Exception as e:
                print("  ev 警告:", str(e)[:160])
                return None

        # ① 空场景就绪；种入假 Key + 余额缓存，侧栏不显示「未连接」报错
        reload()
        ev(r"""(async () => {
          localStorage.setItem("sheetpi.ai.prefs.v1", JSON.stringify({
            enabled: true, model: "deepseek-flash", permissionMode: "auto", rememberKey: false, nickname: "探针",
            replyStyle: "concise", language: "auto", showToolCalls: true, contextScope: "selection",
            allowWholeSheet: false, keepHistory: false, autoCompact: false, compactPercent: 65, summaryMaxChars: 3000,
            wakeWord: "呱呱", voiceName: "", voiceRate: 1.2, voicePitch: 0.8, ttsVoice: "tide",
            voiceSensitivity: "standard", maxToolRounds: 30, compactKeep: 10, customInstructions: "", __v: 5
          }));
          localStorage.setItem("sheetpi.ai.balance.v1", JSON.stringify({ total: "12.00", currency: "CNY", available: true, updatedAt: Date.now() }));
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
          const buf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, ck, new TextEncoder().encode("sk-demo-fake-0000000000000000"));
          localStorage.setItem("sheetpi.agent.key.v1", JSON.stringify({ v: 1, iv: b64(iv), data: b64(new Uint8Array(buf)), savedAt: Date.now() }));
          return true;
        })()""")
        reload(); ev(DEMO); time.sleep(0.8)

        # ② 开始录屏：轮询截屏 4fps（screencast 有脏区合并，打字这种小变化不推帧）
        t0 = time.time()

        def wait(s):
            """边等边截屏：每 0.25s 一张，直到时间到。"""
            deadline = time.time() + s
            while True:
                try:
                    with ws_lock:
                        data = sess.send("Page.captureScreenshot", {"format": "png"})["data"]
                    frames.append((time.time(), base64.b64decode(data)))
                except Exception:
                    pass
                remain = deadline - time.time()
                if remain <= 0:
                    return
                time.sleep(min(0.25, remain))

        # 场景 A：侧栏打字 → 发送 → 建图（~8s）
        ev("document.querySelector('button[aria-label=\"打开智能侧边栏\"]')?.click(); true"); wait(1.2)
        ev(MOCK_FLOW); wait(0.4)
        # 真实键入：CDP Input.insertText 走浏览器输入管线（native setter 跨 world 会 Illegal invocation）
        ev("document.querySelector('.agent-inputbox textarea')?.focus(); true")
        for ch in "做一张柱状图，比较各区域的销售额":
            locked_send("Input.insertText", {"text": ch})
            wait(0.11)
        wait(0.5)
        wait(1.0)  # 打完停一拍
        ev("document.querySelector('.agent-composer .agent-btn.primary')?.click(); true"); wait(3.2)
        # 图已出现：把工具卡的 JSON 参数行收起（改 display，帧里只留「工具 / task」标题），再让回复停 2 秒
        ev("""document.querySelectorAll('.agent-msg.tool .agent-tool-args, .agent-msg.tool .agent-text').forEach((el) => { el.style.display = 'none'; }); true""")
        wait(2.6)

        # 场景 B：语音面板（~5s）
        ev("document.querySelector('.agent-head-actions .agent-icon-btn[title=\"关闭\"]')?.click(); true"); wait(0.8)
        ev(r"""(async () => {
          document.querySelector('button[aria-label="打开语音助手"]')?.click();
          for (let i = 0; i < 25; i++) { await new Promise(r => setTimeout(r, 200)); if (document.querySelector('.voice-panel')) break; }
          return !!document.querySelector('.voice-panel');
        })()""")
        wait(1.0)
        ev(r"""(() => {
          const last = document.querySelector('.voice-last');
          if (last) last.textContent = '已按区域汇总销售额，并做好一张柱状图。华东最高，312.5 万。';
          const tips = document.querySelector('.voice-tips');
          if (tips) tips.remove();
          const st = document.querySelector('.voice-status span:nth-child(2)');
          if (st) st.textContent = '空闲';
          return true;
        })()""")
        wait(3.0)

        stop_flag.set()
        time.sleep(0.4)
        dur = time.time() - t0
        print(f"采集完成：{len(frames)} 帧 / {dur:.1f}s")
    finally:
        dispose(sess)

    for i, (_, data) in enumerate(frames):
        (OUT / f"{i:05d}.png").write_bytes(data)
    print("帧目录:", OUT)


if __name__ == "__main__":
    main()
