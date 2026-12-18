#!/usr/bin/env python3
"""CDP 驱动的浏览器集成测试：加载 xlsx -> 校验快照 -> 设置选区 -> 文本转数值 -> 校验结果"""
import json, os, shutil, subprocess, time, urllib.request, sys, socket, tempfile
from websocket import create_connection

URL = os.environ.get("SHEETPI_URL", "http://localhost:5188/")

# 静音（2026-12-04 用户要求：测试不能发出声音）。本文件有十几个用例会真的打开语音助手面板，
# 那是提示音和 TTS 播报的入口。两道保证：① 进程级 --mute-audio（下方启动参数）；② 页面加载前注入下面这段，
# 把 speak / 振荡器 / 媒体播放 / 音频输出全部拦掉。有实用例的判断只看 DOM 和文案，不依赖是否真的出声。
# 需要听声音的人工调试才设 SHEETPI_ALLOW_AUDIO=1；脚本本身永远不要设。
AUDIO_STUB = (
    "(() => { try { "
    "if (window.speechSynthesis) { window.speechSynthesis.speak = () => {}; } "
    "const AC = window.AudioContext || window.webkitAudioContext; "
    "if (AC) { "
    "const o = AC.prototype.createOscillator; "
    "AC.prototype.createOscillator = function () { const n = o.call(this); n.start = () => {}; n.stop = () => {}; return n; }; "
    "for (const K of ['AudioBufferSourceNode', 'ConstantSourceNode']) { "
    "const P = window[K] && window[K].prototype; if (P && P.start) { P.start = function () {}; } } "
    "const AN = window.AudioNode && window.AudioNode.prototype; "
    "if (AN && AN.connect) { const c = AN.connect; "
    "AN.connect = function (target) { "
    "try { if (target instanceof AudioDestinationNode) { "
    "if (!this.context.__silentGain__) { const g = this.context.createGain(); g.gain.value = 0; c.call(g, this.context.destination); this.context.__silentGain__ = g; } "
    "return c.call(this, this.context.__silentGain__); } } catch (e) {} "
    "return c.apply(this, arguments); }; } "
    "} "
    "HTMLMediaElement.prototype.play = function () { this.muted = true; this.volume = 0; return Promise.resolve(); }; "
    "} catch (e) { window.__AUDIO_STUB_ERROR__ = String(e); } })();"
)

# 每次使用全新浏览器配置与随机端口：避免上次会话恢复拖慢/污染测试
_sock = socket.socket()
_sock.bind(("127.0.0.1", 0))
port = _sock.getsockname()[1]
_sock.close()
profile = tempfile.mkdtemp(prefix="sheetpi-e2e-")
_allow_audio = os.environ.get("SHEETPI_ALLOW_AUDIO") == "1"      # 只有需要听声音的人工调试才设；脚本本身永远不要设
_chrome_cands = [
    os.environ.get("SHEETPI_CHROME"),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
]
_chrome_bin = next((c for c in _chrome_cands if c and os.path.exists(c)), _chrome_cands[1])
chrome = subprocess.Popen([
    _chrome_bin,
    "--headless=new", "--no-sandbox", "--disable-gpu", *([] if _allow_audio else ["--mute-audio"]),
    "--window-size=1440,900", f"--remote-debugging-port={port}",
    "--no-first-run", "--remote-allow-origins=*", f"--user-data-dir={profile}", "about:blank",
], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    info = None
    for _ in range(30):
        time.sleep(0.5)
        try:
            info = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json"))
            break
        except Exception:
            pass
    if not info:
        raise RuntimeError("Chrome 调试端口未就绪")
    ws_url = next(t["webSocketDebuggerUrl"] for t in info if t["type"] == "page")
    ws = create_connection(ws_url, timeout=30)
    state = {"mid": 0}

    def send(method, params=None):
        state["mid"] += 1
        ws.send(json.dumps({"id": state["mid"], "method": method, "params": params or {}}))
        while True:
            msg = json.loads(ws.recv())
            if msg.get("id") == state["mid"]:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg["result"]

    def evalexpr(expr, await_promise=True):
        r = send("Runtime.evaluate", {
            "expression": expr, "awaitPromise": await_promise,
            "returnByValue": True,
        })
        if r.get("exceptionDetails"):
            raise RuntimeError(json.dumps(r["exceptionDetails"], ensure_ascii=False)[:2000])
        return r["result"].get("value")

    send("Page.enable")
    if not _allow_audio:
        send("Page.addScriptToEvaluateOnNewDocument", {"source": AUDIO_STUB})
    send("Page.navigate", {"url": URL})
    # 轮询等待 Univer + 调试钩子就绪
    ready = False
    for _ in range(40):
        time.sleep(0.5)
        try:
            if evalexpr("typeof window.__SHEETPI__ === 'object' && !!window.__SHEETPI__.api", False):
                ready = True
                break
        except Exception:
            pass
    if not ready:
        print("页面未就绪（__SHEETPI__ 未出现，URL=" + URL + "）")
        sys.exit(2)

    ok, fail = [], []
    def check(cond, msg):
        (ok if cond else fail).append(msg)
        print(("ok: " if cond else "FAIL: ") + msg)
    def document_exists(sel):
        return bool(evalexpr(f"!!document.querySelector('{sel}')", False))

    # 1. Univer 已初始化
    check(evalexpr("typeof window.__SHEETPI__ === 'object' && !!window.__SHEETPI__.api", False), "调试钩子存在")

    # 2. 加载测试 xlsx
    r = evalexpr("""(async () => {
      const S0 = window.__SHEETPI__;
      const S = window.__SHEETPI__;
      const buf = await fetch('/test-assets/test.xlsx').then(r => r.arrayBuffer());
      const snap = await S.xlsxToSnapshot(buf);
      window.__IMPORT_SNAP__ = snap;
      await S.loadSnapshot(snap, 'test.xlsx', null);
      await new Promise(r => setTimeout(r, 1200));
      const wb = S.api.getActiveWorkbook();
      return { name: wb.getName(), sheet: wb.getActiveSheet().getSheetName() };
    })()""")
    check(r and r["sheet"] == "测试", f"工作簿加载: {r}")

    # 3. 校验快照内容（值/样式/冻结）
    r = evalexpr("""(async () => {
      const S0 = window.__SHEETPI__;
      const S = window.__SHEETPI__;
      const snap = await S.getSnapshot();
      const sheet = Array.isArray(snap.sheets) ? snap.sheets[0] : Object.values(snap.sheets)[0];
      return {
        a1: sheet.cellData?.[0]?.[0]?.v,
        b1bold: !!sheet.cellData?.[0]?.[1]?.s,
        b2: sheet.cellData?.[1]?.[1]?.v,
        c3: sheet.cellData?.[2]?.[2]?.v, c4: sheet.cellData?.[3]?.[2]?.v,
        freezeY: sheet.freeze?.ySplit,
        colWidth: sheet.columnData?.[0]?.w,
      };
    })()""")
    check(r["a1"] == "名称", f"A1={r['a1']}")
    check(r["b2"] == " 123 ", f"B2 文本=' {r['b2']}'")
    check(r.get("c4") == 1234.5, f"C4 数值={r.get('c4')}")
    check(r["freezeY"] == 1, f"冻结首行 y={r['freezeY']}")
    check(r["colWidth"] == 120, f"列宽={r['colWidth']}")

    # 3.5 导入保真度：背景色 / 字体色 / 字号 / 粗斜体 / 对齐 / 数字格式 / 边框 / 合并 / 公式
    r = evalexpr("""(async () => {
      const snap = window.__IMPORT_SNAP__;
      const sheet = Array.isArray(snap.sheets) ? snap.sheets[0] : Object.values(snap.sheets)[0];
      const st = (cell) => snap.styles?.[cell?.s] ?? cell?.s ?? null;
      const g1 = sheet.cellData?.[0]?.[6], g2 = sheet.cellData?.[1]?.[6];
      const g3 = sheet.cellData?.[2]?.[6], g4 = sheet.cellData?.[3]?.[6];
      const s1 = st(g1) || {}, s2 = st(g2) || {}, s3 = st(g3) || {}, s4 = st(g4) || {};
      return {
        g1_font: s1.font || {bold: s1.bl === 1, italic: s1.it === 1, fontSize: s1.fs, fontName: s1.ff, color: s1.cl},
        g1_bg: s1.bg || s1.background || null,
        g1_align: s1.ht ?? s1.vt ?? null,
        g2_numfmt: s2.n?.pattern || s2.numberFormat?.pattern || null,
        g3_formula: g3?.f || null,
        g3_color: s3.cl || s3.font?.color || null,
        g4_border: s4.bd || s4.borders || null,
        merge: JSON.stringify(sheet.mergeData || []),
        freeze: sheet.freeze,
      };
    })()""")
    f = r.get("g1_font") or {}
    check(bool(f.get("bold")) and f.get("fontSize") == 14, f"G1 粗体/字号14: {f}")
    check(str((f.get("color") or {}).get("rgb", "")).lstrip("#").upper() == "FFFFFF", f"G1 白色字体: {f.get('color')}")
    check(bool(f.get("italic")), "G1 斜体")
    check(str((r.get("g1_bg") or {}).get("rgb", "")).lstrip("#").upper() == "2F6BFF", f"G1 背景色: {r.get('g1_bg')}")
    check(r.get("g1_align") is not None, "G1 对齐")
    check(r.get("g2_numfmt") == "#,##0.00", f"G2 数字格式: {r.get('g2_numfmt')}")
    check(r.get("g3_formula") == "=SUM(E2:E5)", f"G3 公式: {r.get('g3_formula')}")
    check(str((r.get("g3_color") or {}).get("rgb", "")).lstrip("#").upper() == "E5484D", f"G3 红色字体: {r.get('g3_color')}")
    b = r.get("g4_border") or {}
    check(bool(b.get("t") or b.get("top")) and bool(b.get("r") or b.get("right")), f"G4 边框: {b}")
    check("G6:H7" in (r.get("merge") or "") or ('"startRow":5' in (r.get("merge") or "") and '"startColumn":6' in (r.get("merge") or "")), f"合并区: {r.get('merge')}")

    # 3.55 渲染级：Univer 里这些样式是否真的生效（导入后不丢格式的关键）
    r = evalexpr("""(async () => {
      const sheet = window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet();
      const g1 = sheet.getRange(0, 6).getCellStyle() || {};
      const g4 = sheet.getRange(3, 6).getCellStyle() || {};
      return {
        bold: !!g1.bold, italic: !!g1.italic, size: g1.fontSize ?? null,
        color: g1.color?.rgb ?? null, bg: g1.background?.rgb ?? null,
        halign: sheet.getRange(0, 6).getHorizontalAlignment?.(),
        numfmt: sheet.getRange(1, 6).getCellStyle()?.numberFormat?.pattern ?? null,
        g2display: sheet.getRange(1, 6).getDisplayValue(),
        border: !!g4.border,
      };
    })()""")
    check(bool(r["bold"]) and bool(r["italic"]) and r.get("size") == 14, f"渲染: G1 粗体/斜体/14号 {r}")
    check(str(r.get("color")).lstrip("#").upper() == "FFFFFF" and str(r.get("bg")).lstrip("#").upper() == "2F6BFF", f"渲染: G1 白字/蓝底 {r.get('color')}/{r.get('bg')}")
    check(r.get("halign") == "center", f"渲染: G1 居中 {r.get('halign')}")
    check(r.get("numfmt") == "#,##0.00" and r.get("g2display") == "1,234.57", f"渲染: 数字格式 {r.get('numfmt')} / {r.get('g2display')}")
    check(bool(r.get("border")), "渲染: 边框")

    # 3.6 保存再导入：格式/公式/冻结必须仍在
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const conv = await import('/src/convert.ts');
      const buf = await conv.snapshotToXlsx(window.__IMPORT_SNAP__);
      const snap2 = await conv.xlsxToSnapshot(buf);
      const sheet = Array.isArray(snap2.sheets) ? snap2.sheets[0] : Object.values(snap2.sheets)[0];
      const st = (cell) => snap2.styles?.[cell?.s] ?? cell?.s ?? {};
      const g1 = st(sheet.cellData?.[0]?.[6]), g2 = st(sheet.cellData?.[1]?.[6]);
      return {
        bold: g1?.bl === 1 || !!g1?.font?.bold, size: g1?.fs ?? g1?.font?.fontSize ?? null,
        color: g1?.cl?.rgb ?? g1?.font?.color?.rgb ?? null, bg: g1?.bg?.rgb ?? g1?.background?.rgb ?? null,
        numfmt: g2?.n?.pattern ?? g2?.numberFormat?.pattern ?? null,
        formula: sheet.cellData?.[2]?.[6]?.f ?? null,
        freeze: sheet.freeze?.ySplit ?? null,
        merge: JSON.stringify(sheet.mergeData || []),
      };
    })()""")
    check(bool(r.get("bold")) and r.get("size") == 14, f"回读粗体/字号: {r}")
    check(str(r.get("color")).lstrip("#").upper() == "FFFFFF" and str(r.get("bg")).lstrip("#").upper() == "2F6BFF", f"回读字体色/背景: {r.get('color')}/{r.get('bg')}")
    check(r.get("numfmt") == "#,##0.00", f"回读数字格式: {r.get('numfmt')}")
    check(r.get("formula") == "=SUM(E2:E5)", f"回读公式: {r.get('formula')}")
    check(r.get("freeze") == 1, f"回读冻结: {r.get('freeze')}")
    check('"startRow":5' in (r.get("merge") or "") or "G6:H7" in (r.get("merge") or ""), f"回读合并: {r.get('merge')}")

    # 4. 设置选区 B2:B5（sheet 级 API）并执行真实 textToNumbers
    r = evalexpr("""(async () => {
      const S0 = window.__SHEETPI__;
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook(); // loadSnapshot 之后重新获取
      const sheet = wb.getActiveSheet();
      const range = sheet.getRange(1, 1, 4, 1); // B2:B5
      try { sheet.setActiveRange(range); } catch(e) { return { setActiveErr: String(e).slice(0,100) }; }
      const res = S.textToNumbers();
      const after = JSON.stringify(sheet.getRange(1, 1, 4, 1).getValues());
      return { changed: res.changed, after };
    })()""")
    print("step4 result:", json.dumps(r, ensure_ascii=False)[:400])
    check(r["changed"] == 4, f"转换了 4 个文本数字（实际 {r['changed']}）")
    after = str(r.get("after"))
    check(" 123 " not in after or '"123"' in after, "B2 文本已转数值")
    check("1234.5" in after, "千分位文本已转 1234.5")
    check("99" in after, "￥99 已转 99")

    # 4.5 崩溃恢复备份：写入备份 -> 读取校验 -> 恢复加载
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const snap = await S.getSnapshot();
      await S.saveBackup(snap, '备份测试.xlsx');
      const b = await S.getBackup();
      return { name: b?.name, hasSheets: !!(b?.snapshot?.sheets) };
    })()""")
    check(r["name"] == "备份测试.xlsx", "备份写入与读取")
    check(bool(r["hasSheets"]), "备份快照含 sheets")

    # 5. 保存链路：getSnapshot -> snapshotToXlsx -> exceljs 重载校验（全部在浏览器内）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const snap = await S.getSnapshot();
      const conv = await import('/src/convert.ts');
      const buf = await conv.snapshotToXlsx(snap);
      const ExcelJS = (await import('/node_modules/.vite/deps/exceljs.js?v=' + Object.keys(window.__vite_plugin_react_preamble_installed__ ? {} : {}))).default;
      return { size: buf.byteLength };
    })()""") if False else evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const snap = await S.getSnapshot();
      const conv = await import('/src/convert.ts');
      const buf = await conv.snapshotToXlsx(snap);
      return { size: buf.byteLength, sheetName: snap && (Array.isArray(snap.sheets) ? snap.sheets[0] : Object.values(snap.sheets)[0])?.name };
    })()""")
    print("saved xlsx bytes:", r)
    check(bool(r and r["size"] and r["size"] > 4000), f"生成 xlsx 字节 {r and r['size']}")
    check(bool(r and r["sheetName"] == "测试"), "快照 sheet 名保留")

    # 6. 脏标记状态（text2num 改动后应显示未保存）
    r = evalexpr("document.querySelector('.status')?.textContent")
    check(r == "未保存", f"状态栏显示未保存: {r}")

    # 8. 选区统计（Univer footer 原生 statisticBar，E2:E5 = 10/20/30/40 → "求和: 100"）
    evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const sheet = wb.getActiveSheet();
      sheet.setActiveRange(sheet.getRange(1, 4, 4, 1));
      await new Promise(r => setTimeout(r, 900));
      return true;
    })()""")
    import re as _re
    sb = evalexpr("""(() => {
      const el = document.querySelector('.univer-container footer');
      return el ? el.textContent.trim() : '';
    })()""", False) or ""
    check(_re.search(r"Σ\s*100\.00\s*元", sb) or _re.search(r"求和[:\s]*100", sb), f"底栏求和 100: {sb!r}")
    check(not document_exists(".statusbar"), "自制状态栏已移除（复用 Univer 原生）")
    # 文本选区 → 计数
    evalexpr("""(async () => {
      const wb = window.__SHEETPI__.api.getActiveWorkbook();
      const sheet = wb.getActiveSheet();
      sheet.setActiveRange(sheet.getRange(1, 0, 4, 1)); // A2:A5 纯文本
      await new Promise(r => setTimeout(r, 900));
      return true;
    })()""")
    sb2 = evalexpr("""(() => {
      const el = document.querySelector('.univer-container footer');
      return el ? el.textContent.trim() : '';
    })()""", False) or ""
    check(_re.search(r"计数[:\s]*4", sb2), f"文本选区显示计数 4: {sb2!r}")

    # 9. 汇总表（行=名称，列=城市，值=金额求和）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const sheet = wb.getActiveSheet();
      sheet.setActiveRange(sheet.getRange(0, 0, 5, 5));
      try {
        const res = S.buildSummary({ rowField: 0, colField: 3, valueField: 4, agg: 'sum' });
        await new Promise(r => setTimeout(r, 1200));
        const sum = wb.getSheetByName(res.sheetName);
        const grid = sum.getRange('A1:D6').getDisplayValues();
        return { res, grid, sheetName: sum.getSheetName() };
      } catch (e) { return { error: String(e) }; }
    })()""")
    if isinstance(r, dict) and r.get("error"):
        check(False, f"汇总表生成失败: {r['error'][:200]}")
    else:
        g = r["grid"]
        flat = lambda row: [str(c) if c is not None else "" for c in row]
        check(flat(g[0]) == ["名称", "北京", "上海", "总计"], f"汇总表表头: {flat(g[0])}")
        def row_nums(row):
            return [row[0]] + [round(float(str(x).replace(",", "")), 2) for x in row[1:]]
        check(row_nums(g[1]) == ["苹果", 10, 0, 10], f"苹果行: {flat(g[1])}")
        check(row_nums(g[2]) == ["香蕉", 0, 20, 20], f"香蕉行: {flat(g[2])}")
        check(row_nums(g[3]) == ["橙子", 30, 0, 30], f"橙子行: {flat(g[3])}")
        check(row_nums(g[4]) == ["葡萄", 0, 40, 40], f"葡萄行: {flat(g[4])}")
        check(row_nums(g[5]) == ["总计", 40, 60, 100], f"总计行: {flat(g[5])}")

    # 10. 公式联动：改源数据 E2 10→100，北京/总计应 +90
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      wb.getSheetByName('测试').getRange(1, 4, 1, 1).setValue(100);
      await new Promise(r => setTimeout(r, 1000));
      const sum = wb.getSheetByName('汇总表');
      return { b6: String(sum.getRange('B6').getDisplayValue()), d6: String(sum.getRange('D6').getDisplayValue()) };
    })()""")
    def _num(v):
        try: return round(float(str(v).replace(",", "")), 2)
        except Exception: return v
    check(r and _num(r["b6"]) == 130, f"北京总计联动为 130: {r and r['b6']}")
    check(r and _num(r["d6"]) == 190, f"总计联动为 190: {r and r['d6']}")

    # 11. 排序：选 E1:E5（单列，应自动扩展整行），点击降序按钮（真实 DOM 点击）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const sheet = wb.getSheetByName('测试');
      sheet.activate();
      await new Promise(r => setTimeout(r, 300));
      sheet.setActiveRange(sheet.getRange(0, 4, 5, 1));
      await new Promise(r => setTimeout(r, 300));
      const btn = document.querySelector('button[title*="降序"]');
      if (!btn) return { error: '降序按钮未找到' };
      btn.click();
      await new Promise(r => setTimeout(r, 1400));
      const sheet2 = window.__SHEETPI__.api.getActiveWorkbook().getSheetByName('测试');
      const vals = sheet2.getRange(1, 0, 4, 5).getValues();
      return { rows: vals.map(row => row.map(c => (c && typeof c === 'object') ? c.v : c)) };
    })()""")
    if isinstance(r, dict) and r.get("error"):
        check(False, r["error"])
    else:
        rows = r["rows"]
        names = [row[0] for row in rows]
        check(names == ["苹果", "葡萄", "橙子", "香蕉"], f"按金额降序: {names}")
        check(rows[0][3] == "北京" and rows[0][4] == 100, f"首行数据未错位: {rows[0]}")
        check(rows[1][3] == "上海" and rows[1][4] == 40, f"次行数据未错位: {rows[1]}")

    # 12. 排序后汇总表公式仍正确（SUMIFS 按值匹配，与行序无关）
    r = evalexpr("""(async () => {
      await new Promise(r => setTimeout(r, 600));
      const wb = window.__SHEETPI__.api.getActiveWorkbook();
      const sum = wb.getSheetByName('汇总表');
      return { b6: String(sum.getRange('B6').getDisplayValue()), d6: String(sum.getRange('D6').getDisplayValue()) };
    })()""")
    check(r and _num(r["b6"]) == 130, f"排序后北京总计仍 130: {r and r['b6']}")
    check(r and _num(r["d6"]) == 190, f"排序后总计仍 190: {r and r['d6']}")

    # 13. 升序（API 直调）：按 C 列数值升序
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const sheet = wb.getSheetByName('测试');
      sheet.activate();
      await new Promise(r => setTimeout(r, 300));
      sheet.setActiveRange(sheet.getRange(0, 2, 5, 1)); // C 列（单列，自动扩展整行）
      await new Promise(r => setTimeout(r, 300));
      const res = await S.sortSelection('asc');
      await new Promise(r => setTimeout(r, 900));
      const sheet2 = S.api.getActiveWorkbook().getSheetByName('测试');
      const vals = sheet2.getRange(1, 0, 4, 5).getValues();
      return { res, names: vals.map(row => (row[0] && typeof row[0] === 'object') ? row[0].v : row[0]) };
    })()""")
    check(r and r["res"]["sorted"] and r["res"]["rows"] == 4, f"升序执行: {r and r['res']}")
    # 降序后行序 [苹果123, 葡萄99, 橙子1234.5, 香蕉123]，按 C 南稳定升序 → 葡萄99, 苹果123, 香蕉123, 橙子1234.5
    check(r and r["names"] == ["葡萄", "苹果", "香蕉", "橙子"], f"按 C 列升序: {r and r['names']}")

    # 14. 汇总表弹窗（真实 DOM：打开 → 校验下拉默认值 → 生成）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const sheet = wb.getSheetByName('测试');
      sheet.setActiveRange(sheet.getRange(0, 0, 5, 5));
      await new Promise(r => setTimeout(r, 300));
      const btn = document.querySelector('button[title*="汇总表"]');
      if (!btn) return { error: '汇总表按钮未找到' };
      btn.click();
      await new Promise(r => setTimeout(r, 300));
      const modal = document.querySelector('.modal');
      if (!modal) return { error: '弹窗未出现' };
      const pvCol = modal.querySelector('.pv-col');
      const pvRow = modal.querySelector('.pv-row');
      const defaults = [
        pvRow ? pvRow.querySelectorAll('.assign-tag').length : 0,
        pvCol ? pvCol.querySelectorAll('.assign-tag').length : 0,
      ];
      // 无默认选择：手动指定行字段 + 数值字段求和
      const pick = async (chip, item) => {
        chip.click();
        await new Promise(r => setTimeout(r, 260));
        [...document.querySelectorAll('.field-menu-btn')].find(e => e.textContent === item)?.click();
        await new Promise(r => setTimeout(r, 260));
      };
      const chips = [...modal.querySelectorAll('.field-chip-btn')];
      await pick(chips[0], '行字段');
      await pick(chips.find(c => c.classList.contains('num')) ?? chips[1], '求和');
      const genBtn = [...modal.querySelectorAll('button')].find(b => b.textContent === '生成');
      genBtn.click();
      await new Promise(r => setTimeout(r, 1500));
      const closed = !document.querySelector('.modal');
      const sum = wb.getSheetByName('汇总表');
      const b2 = sum ? String(sum.getRange('B2').getDisplayValue()) : null;
      return { defaults, closed, b2, activeSheet: wb.getActiveSheet().getSheetName() };
    })()""")
    if isinstance(r, dict) and r.get("error"):
        check(False, r["error"])
    else:
        check(r["defaults"][0] == 0 and r["defaults"][1] == 0, f"弹窗默认不选行列: {r['defaults']}")
        check(r["closed"], "生成后弹窗关闭")
        check(str(r["activeSheet"]).startswith("汇总表"), f"生成后激活汇总表: {r['activeSheet']}")
        check(r["b2"] is not None, "弹窗路径生成的汇总表可读")

    # 15. 无列字段 + 计数聚合（API）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const sheet = wb.getSheetByName('测试');
      sheet.activate();
      sheet.setActiveRange(sheet.getRange(0, 0, 5, 5));
      await new Promise(r => setTimeout(r, 200));
      const res = S.buildSummary({ rowField: 3, colField: null, valueField: null, agg: 'count' });
      await new Promise(r => setTimeout(r, 1200));
      const sum = wb.getSheetByName(res.sheetName);
      const g = sum.getRange('A1:B4').getDisplayValues();
      const note = sum.getRange('A5').getDisplayValue();
      return { res, g: g.map(row => row.map(c => String(c))), note };
    })()""")
    g = r["g"]
    # 升序后行序 [葡萄(上海), 苹果(北京), 香蕉(上海), 橙子(北京)]，城市首现顺序：上海、北京
    check(g[0] == ["城市", "计数"], f"计数表头: {g[0]}")
    check(g[1] in (["上海", "2"], ["上海", "2.00"]), f"上海=2: {g[1]}")
    check(g[2] in (["北京", "2"], ["北京", "2.00"]), f"北京=2: {g[2]}")
    check(g[3] == ["总计", "4.00"] or g[3] == ["总计", "4"], f"总计=4: {g[3]}")
    check("注：" in str(r.get("note")) and "计数" in str(r.get("note")), f"汇总表下备注: {r.get('note')}")

    # 15.5 精简格式栏：加粗 / 居中 / 边框 / 数字格式 / 冻结切换
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const sheet = S.api.getActiveWorkbook().getActiveSheet();
      sheet.setActiveRange(sheet.getRange(1, 1, 2, 2));
      await new Promise(r => setTimeout(r, 1400));
      const beforeBold = !!sheet.getRange(1, 1).getCellStyle()?.bold;
      const click = (t) => {
        const el = [...document.querySelectorAll('.formatbar [title]')].find(e => e.getAttribute('title').includes(t));
        if (!el) return false; el.click(); return true;
      };
      const clicked = { bold: click('加粗') };
      click('水平对齐');
      await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.popover-item')].find(e => e.textContent.includes('居中'))?.click();
      clicked.center = true;
      await new Promise(r => setTimeout(r, 500));
      click('数字格式');
      await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.popover-item')].find(e => e.textContent === '千分位')?.click();
      await new Promise(r => setTimeout(r, 700));
      const st = sheet.getRange(1, 1).getCellStyle();
      // 边框切换：记录点击前的状态，点一下应翻转
      const beforeBorder = !!sheet.getRange(2, 2).getCellStyle()?.border;
      sheet.setActiveRange(sheet.getRange(2, 2));
      click('边框'); await new Promise(r => setTimeout(r, 500));
      const afterBorder = !!sheet.getRange(2, 2).getCellStyle()?.border;
      // 冻结菜单：取消再冻结首行
      [...document.querySelectorAll('.formatbar button[title]')].find(b=>b.getAttribute('title').startsWith('冻结')).click(); await new Promise(r => setTimeout(r, 300));
      const items = [...document.querySelectorAll('.popover-item')];
      items.find(e => e.textContent.includes('取消冻结'))?.click();
      await new Promise(r => setTimeout(r, 400));
      const off = sheet.getFrozenRowRange?.();
      [...document.querySelectorAll('.formatbar button[title]')].find(b=>b.getAttribute('title').startsWith('冻结')).click(); await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.popover-item')].find(e => e.textContent.includes('首行'))?.click();
      await new Promise(r => setTimeout(r, 400));
      const on = sheet.getFrozenRowRange?.();
      return {
        clicked, beforeBold,
        bold: !!st?.bold, borderFlipped: beforeBorder !== afterBorder, border: afterBorder, numfmt: st?.numberFormat?.pattern ?? null,
        halign: sheet.getRange(1, 1).getHorizontalAlignment?.(),
        frozenOff: off ? off.startRow : null, frozenOn: on ? on.startRow : null,
        hasRibbon: (document.body.innerText.includes('开始') && document.body.innerText.includes('公式')),
      };
    })()""")
    check(all(r["clicked"].values()), f"格式栏按钮存在并可点击: {r['clicked']}")
    check(bool(r["bold"]) != bool(r.get("beforeBold")) and r.get("halign") == "center", f"加粗切换/居中生效: {r.get('beforeBold')}→{r['bold']} align={r.get('halign')}")
    check(bool(r["borderFlipped"]), "边框按钮可切换（加/清）")
    check(r.get("numfmt") == "#,##0.00", f"数字格式生效: {r.get('numfmt')}")
    check(r.get("frozenOff") != r.get("frozenOn"), f"冻结菜单切换有效: 取消={r.get('frozenOff')} 首行={r.get('frozenOn')}")
    check(r.get("hasRibbon") is False, "Univer 自带功能区已隐藏")

    # 15.6 多文件标签：新建 → 切换 → 关闭
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const before = S.docs().length;
      const add = document.querySelector('.tab-add'); add?.click();
      await new Promise(r => setTimeout(r, 1200));
      const afterAdd = S.docs().length;
      const tabs = [...document.querySelectorAll('.doc-tab')];
      tabs[0]?.querySelector('.doc-tab-name')?.click();
      await new Promise(r => setTimeout(r, 800));
      const activeName = document.querySelector('.doc-tab.active .doc-name')?.textContent;
      const closeBtn = document.querySelector('.doc-tab.active .doc-close');
      closeBtn?.click();
      await new Promise(r => setTimeout(r, 800));
      return { before, afterAdd, afterClose: S.docs().length, activeName, tabCount: document.querySelectorAll('.doc-tab').length };
    })()""")
    check(r["afterAdd"] == r["before"] + 1, f"新建标签: {r['before']}→{r['afterAdd']}")
    check(r["activeName"] == "季度销售表.xlsx" or r["activeName"] is not None, f"切换标签成功: {r.get('activeName')}")
    check(r["afterClose"] == r["afterAdd"] - 1, f"关闭标签: {r['afterAdd']}→{r['afterClose']}")

    # 15.7 设置弹窗：多级选项卡（功能/外观/通用/快捷键）、勾选隐藏按钮、恢复默认
    r = evalexpr("""(async () => {
      const gear = [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').includes('设置'));
      gear?.click();
      await new Promise(r => setTimeout(r, 400));
      const modal = document.querySelector('.settings-modal');
      const tabs = [...(modal?.querySelectorAll('.settings-tab') || [])].map(e => e.textContent);
      const groups = [...(modal?.querySelectorAll('.settings-group-title') || [])].map(e => e.textContent);
      const before = document.querySelectorAll('.actionbar .txt-btn').length;
      const cb = [...(modal?.querySelectorAll('.settings-item') || [])]
        .find(e => e.textContent.includes('文本转数值'))?.querySelector('input');
      cb?.click();
      await new Promise(r => setTimeout(r, 300));
      const after = document.querySelectorAll('.actionbar .txt-btn').length;
      const reset = [...(modal?.querySelectorAll('.settings-foot button') || [])].find(b => b.textContent.includes('恢复'));
      reset?.click();
      await new Promise(r => setTimeout(r, 300));
      const restored = document.querySelectorAll('.actionbar .txt-btn').length;
      // 外观页：图标大小 + 主题
      modal.querySelectorAll('.settings-tab')[1]?.click();
      await new Promise(r => setTimeout(r, 300));
      const segBtns = [...modal.querySelectorAll('.seg-btn')];
      segBtns.find(b => b.textContent === '大')?.click();
      await new Promise(r => setTimeout(r, 300));
      const bgLight = getComputedStyle(document.body).backgroundColor;
      segBtns.find(b => b.textContent.includes('夏·碧波'))?.click();
      await new Promise(r => setTimeout(r, 400));
      const bgCool = getComputedStyle(document.body).backgroundColor;
      const coolApplied = bgCool !== bgLight && document.documentElement.dataset.theme === 'summer';
      segBtns.find(b => b.textContent === '深色')?.click();
      await new Promise(r => setTimeout(r, 400));
      const darkApplied = document.documentElement.dataset.theme === 'dark';
      const bgDark = getComputedStyle(document.body).backgroundColor;
      segBtns.find(b => b.textContent.includes('春·青芽'))?.click();
      await new Promise(r => setTimeout(r, 300));
      const iconVar = getComputedStyle(document.documentElement).getPropertyValue('--icon-size').trim();
      const theme = document.documentElement.dataset.theme;
      const fbBtnHeight = Math.round(document.querySelector('.formatbar .fb-btn')?.getBoundingClientRect().height ?? 0);

      // 通用页
      modal.querySelectorAll('.settings-tab')[2]?.click();
      await new Promise(r => setTimeout(r, 250));
      const hasDefaultOpen = !!modal.querySelector('.pref-check input');
      // 快捷键页
      [...modal.querySelectorAll('.settings-tab')].find(b => b.textContent === '快捷键')?.click();
      await new Promise(r => setTimeout(r, 250));
      const shortcuts = modal.querySelectorAll('kbd').length;
      const done = [...(modal.querySelectorAll('.settings-foot button') || [])].find(b => b.textContent === '完成');
      done?.click();
      await new Promise(r => setTimeout(r, 300));
      return { open: !!modal, tabs, groups, before, after, restored, closed: !document.querySelector('.settings-modal'), iconVar, theme, fbBtnHeight, hasDefaultOpen, shortcuts, coolApplied, darkApplied, bgDark };
    })()""")
    check(bool(r["open"]), "设置弹窗可打开")
    check(r["tabs"] == ["功能显示", "外观", "通用", "智能", "快捷键"], f"设置选项卡: {r['tabs']}")
    # 2026-11-27 功能显示从 27 个开关补到 54 个：分组从三个变成四个（格式栏单独一组，界面和顶栏合并成一组）
    check(r["groups"] == ["文件", "数据处理", "格式栏", "界面与顶栏"], f"功能页分组: {r['groups']}")
    check(r["after"] == r["before"] - 1, f"取消勾选后按钮隐藏: {r['before']}→{r['after']}")
    check(r["restored"] == r["before"], f"恢复默认: {r['restored']}")
    check(r.get("iconVar") == "19px" and r.get("fbBtnHeight") == 34, f"图标大小跟随: {r.get('iconVar')}/{r.get('fbBtnHeight')}")
    check(r.get("theme") == "spring", f"主题切换: {r.get('theme')}")
    check(bool(r.get("coolApplied")), f"夏季主题生效: {r.get('coolApplied')}")
    check(bool(r.get("darkApplied")) and r.get("bgDark") not in (None, "rgba(0, 0, 0, 0)"), f"深色主题生效: {r.get('bgDark')}")
    check(bool(r.get("hasDefaultOpen")), "通用页含默认打开选项")
    check(r.get("shortcuts", 0) >= 6, f"快捷键页条目: {r.get('shortcuts')}")
    check(bool(r["closed"]), "完成按钮关闭弹窗")
    evalexpr("""(() => { localStorage.removeItem('sheetpi.ui'); return true; })()""")

    # 15.7b 帮助中心 / 索引搜索 / 帮助模式
    r = evalexpr("""(async () => {
      const helpBtn = [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').includes('帮助中心'));
      if (!helpBtn) return { error: '帮助按钮未找到' };
      helpBtn.click();
      await new Promise(r => setTimeout(r, 300));
      const modal = !!document.querySelector('.help-modal');
      const total = document.querySelectorAll('.help-nav-item').length;
      const newNav = [...document.querySelectorAll('.help-nav-item')].find(b => b.textContent === '新建');
      newNav?.click();
      await new Promise(r => setTimeout(r, 120));
      const buttonPreview = document.querySelector('.help-button-preview .help-button-label')?.textContent ?? '';
      const navIconCount = document.querySelectorAll('.help-nav-icon').length;
      const beautyNav = [...document.querySelectorAll('.help-nav-item')].find(b => b.textContent.includes('一键美化表头'));
      beautyNav?.click();
      await new Promise(r => setTimeout(r, 180));
      const beautyVisual = !!document.querySelector('.help-visual');
      const input = document.querySelector('.help-search input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '图表'); input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 250));
      const filtered = document.querySelectorAll('.help-nav-item').length;
      [...document.querySelectorAll('.help-actions button')].find(b => b.textContent === '进入帮助模式')?.click();
      await new Promise(r => setTimeout(r, 300));
      const bar = !!document.querySelector('.help-mode-bar');
      const newBtn = [...document.querySelectorAll('.actionbar button[title]')].find(b => b.getAttribute('title').startsWith('新建'));
      newBtn?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 150));
      const floatTitle = document.querySelector('.help-float-title')?.textContent ?? '';
      const floatPreview = document.querySelector('.help-float .help-button-label')?.textContent ?? '';
      const beautyBtn = [...document.querySelectorAll('.actionbar button[title]')].find(b => b.getAttribute('title').startsWith('一键美化表头'));
      beautyBtn?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 150));
      const beautyFloatTitle = document.querySelector('.help-float-title')?.textContent ?? '';
      const borderBtn = [...document.querySelectorAll('.formatbar button[title]')].find(b => b.getAttribute('title').startsWith('边框'));
      borderBtn?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 150));
      const borderFloatTitle = document.querySelector('.help-float-title')?.textContent ?? '';
      const ring = document.querySelector('.help-target-ring');
      const ringBorder = ring ? getComputedStyle(ring).borderColor : '';
      const floatRect = document.querySelector('.help-float')?.getBoundingClientRect?.();
      const floatWidth = floatRect?.width ?? 0;
      const floatCenter = floatRect ? floatRect.left + floatRect.width / 2 : 0;
      const before = document.querySelectorAll('.doc-tab').length;
      newBtn?.click();
      await new Promise(r => setTimeout(r, 250));
      const after = document.querySelectorAll('.doc-tab').length;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await new Promise(r => setTimeout(r, 250));
      return { modal, total, filtered, bar, floatTitle, buttonPreview, navIconCount, beautyVisual, floatPreview, beautyFloatTitle, borderFloatTitle, ringBorder, floatWidth, floatCenter, viewportWidth: window.innerWidth, before, after, exited: !document.querySelector('.help-mode-bar') };
    })()""")
    if isinstance(r, dict) and r.get("error"):
        check(False, r["error"])
    else:
        check(r["modal"] and r["total"] >= 20, f"帮助中心可打开且有索引: {r['total']}")
        check(0 < r["filtered"] < r["total"], f"帮助中心搜索过滤: {r['total']} -> {r['filtered']}")
        check(r["bar"], "进入帮助模式")
        check("新建" in str(r["buttonPreview"]), f"帮助中心显示对应功能区按钮: {r['buttonPreview']}")
        check(int(r["navIconCount"] or 0) > 0, f"帮助索引有按钮图标: {r['navIconCount']}")
        check(r["beautyVisual"], "帮助条目有可视化示意")
        check("新建" in str(r["floatTitle"]), f"帮助模式悬停显示说明: {r['floatTitle']}")
        check("新建" in str(r["floatPreview"]), f"帮助浮层显示对应按钮: {r['floatPreview']}")
        check("一键美化表头" in str(r["beautyFloatTitle"]) and "格式工具栏" not in str(r["beautyFloatTitle"]), f"美化按钮帮助匹配正确: {r['beautyFloatTitle']}")
        check("边框" in str(r["borderFloatTitle"]) and "格式工具栏" not in str(r["borderFloatTitle"]), f"边框按钮帮助匹配正确: {r['borderFloatTitle']}")
        check("rgb(229, 72, 77)" in str(r["ringBorder"]), f"帮助模式选中按钮红色边框: {r['ringBorder']}")
        check(float(r["floatWidth"] or 0) >= 380, f"帮助浮层宽度: {r['floatWidth']}")
        check(abs(float(r["floatCenter"] or 0) - float(r["viewportWidth"] or 0) / 2) < 4, f"帮助浮层水平居中: {r['floatCenter']} / {r['viewportWidth']}")
        check(r["before"] == r["after"], "帮助模式阻止按钮误触")
        check(r["exited"], "Esc 退出帮助模式")

    # 15.7c 透视表导入提示
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const snap = await S.getSnapshot();
      await S.loadSnapshot({ ...snap, __pivots: { count: 2, sheets: ['PivotTable', 'PivotChart'] } }, '透视提示.xlsx', null);
      await new Promise(r => setTimeout(r, 500));
      const text = document.querySelector('.pivot-notice')?.textContent ?? '';
      document.querySelector('.pivot-notice button')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { text, cleared: !document.querySelector('.pivot-notice') };
    })()""")
    check("2 个数据透视表" in str(r.get("text")) and "保留" in str(r.get("text")) and "自动刷新" in str(r.get("text")), f"透视表提示可见: {r.get('text')}")
    check(r.get("cleared"), "透视表提示可关闭")

    # 15.7c2 透视编辑后另存：带 __pivotRaw 的快照 → 改一格 → 另存 → 抓下载 → 回读部件
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      let fb;
      try { fb = await fetch('/test-assets/pivot/F1.xlsx'); } catch (e) { return { missing: true, err: String(e) }; }
      if (!fb.ok) return { missing: true, status: fb.status };
      const buf = await fb.arrayBuffer();
      const snap = await S.xlsxToSnapshot(buf);
      await S.loadSnapshot(snap, '透视-另存.xlsx', null);
      await new Promise(r => setTimeout(r, 900));
      const wb = S.api.getActiveWorkbook();
      const ws = wb.getSheetByName('订单明细');
      try { wb.setActiveSheet?.(ws); } catch (e) {}
      ws.getRange(1, 3, 1, 1).setValue(4321);
      await new Promise(r => setTimeout(r, 500));
      const doc = S.docs().find(d => d.name === '透视-另存.xlsx');
      const dirtyAfterEdit = !!doc?.dirty;
      try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
      let captured = null;
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
      const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
      saveBtn?.click();
      await new Promise(r => setTimeout(r, 600));
      const modalText = document.querySelector('.modal-mask .modal-hint')?.textContent ?? '';
      const okBtn = document.querySelector('.modal-mask .modal-actions button.primary') || document.querySelector('.modal-mask .modal-actions button:last-child');
      okBtn?.click();
      for (let i = 0; i < 60 && !captured; i++) await new Promise(r => setTimeout(r, 250));
      URL.createObjectURL = origCreate;
      let b64 = null, bytesLen = 0;
      if (captured) {
        const ab = await captured.arrayBuffer();
        bytesLen = ab.byteLength;
        const u8 = new Uint8Array(ab);
        let s = '';
        for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        b64 = btoa(s);
      }
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { missing: false, dirtyAfterEdit, modalText, bytesLen, b64 };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"透视另存用例需要先生成夹具 public/test-assets/pivot/F1.xlsx（{r}）")
    elif isinstance(r, dict):
        check(r.get("dirtyAfterEdit"), "透视另存：改一格后文档标记未保存")
        check("下载" in str(r.get("modalText")), f"透视另存：无文件系统权限时提示浏览器下载: {r.get('modalText')!r}")
        check(bool(r.get("b64")), f"透视另存：另存触发下载（{r.get('bytesLen')} 字节）")
        if r.get("b64"):
            import base64, io, zipfile
            zbuf = base64.b64decode(r["b64"])
            with zipfile.ZipFile(io.BytesIO(zbuf)) as zf:
                names = set(zf.namelist())
                pt = "xl/pivotTables/pivotTable1.xml" in names
                cd = zf.read("xl/pivotCache/pivotCacheDefinition1.xml").decode("utf-8") if "xl/pivotCache/pivotCacheDefinition1.xml" in names else ""
                wb = zf.read("xl/workbook.xml").decode("utf-8") if "xl/workbook.xml" in names else ""
                ct = zf.read("[Content_Types].xml").decode("utf-8") if "[Content_Types].xml" in names else ""
                rels = [zf.read(n).decode("utf-8") for n in names if n.startswith("xl/worksheets/_rels/") and n.endswith(".rels")]
                xmls = [zf.read(n).decode("utf-8") for n in names if n.startswith("xl/worksheets/") and n.endswith(".xml") and "/_rels/" not in n]
            check(pt, "透视另存：输出含 pivotTable 部件")
            check('refreshOnLoad="1"' in cd, "透视另存：编辑保存的缓存定义带 refreshOnLoad=1")
            check("<pivotCaches" in wb, "透视另存：输出 workbook 有 <pivotCaches>")
            check("pivotTable" in ct and any("pivotTable" in x for x in rels), "透视另存：Content_Types 与 sheet rels 接线保留")
            check(any("4321" in x for x in xmls), "透视另存：编辑的源数据写入输出")
    else:
        check(False, f"透视另存用例异常: {r}")

    # 15.7c3 透视创建弹窗（PB-4）：选区 → 打开弹窗 → 配行/列/值 → 确认 → 新表静态区 → Esc/重开
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const snap = await S.getSnapshot();
      await S.loadSnapshot(snap, '透视创建.xlsx', null);
      await new Promise(r => setTimeout(r, 600));
      const wb = S.api.getActiveWorkbook();
      const ws = wb.getActiveSheet();
      const srcName = ws.getSheetName();
      // 自造通用假数据：区域 / 产品 / 季度 / 销售额（东区/西区、甲/乙、Q1/Q2）
      const rows = [
        ['区域', '产品', '季度', '销售额'],
        ['东区', '甲', 'Q1', 100], ['东区', '乙', 'Q2', 200], ['东区', '甲', 'Q1', 50],
        ['西区', '甲', 'Q1', 70], ['西区', '乙', 'Q2', 80], ['西区', '甲', 'Q2', 150],
        ['东区', '乙', 'Q2', 30], ['西区', '乙', 'Q1', 60], ['东区', '甲', 'Q2', 120],
        ['西区', '甲', 'Q1', 90], ['东区', '乙', 'Q1', 110],
      ];
      ws.getRange(0, 0, rows.length, 4).setValues(rows);
      await new Promise(r => setTimeout(r, 400));
      ws.setActiveRange(ws.getRange(0, 0, rows.length, 4));
      await new Promise(r => setTimeout(r, 300));
      const btn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').includes('数据透视表'));
      if (!btn) return { error: '透视按钮未找到' };
      btn.click();
      await new Promise(r => setTimeout(r, 400));
      const modal = document.querySelector('.pivot-modal');
      if (!modal) return { error: '透视弹窗未出现' };
      const emptyPreview = !!modal.querySelector('.pivot-preview-empty');
      const chips = [...modal.querySelectorAll('.field-chip-btn')];
      const numChip = chips.findIndex(c => c.classList.contains('num'));
      const pick = async (chip, item) => {
        chip.click();
        await new Promise(r => setTimeout(r, 260));
        const pops = [...document.querySelectorAll('.popover')];
        const pop = pops[pops.length - 1];
        const target = pop ? [...pop.querySelectorAll('button')].find(e => e.textContent === item) : null;
        if (!target) return false;
        target.click();
        await new Promise(r => setTimeout(r, 260));
        return true;
      };
      const okRow = await pick(chips[0], '行字段');
      const okCol = await pick(chips[2], '列字段');
      const okVal = numChip >= 0 ? await pick(chips[numChip], '求和') : false;
      await new Promise(r => setTimeout(r, 300));
      const modal2 = document.querySelector('.pivot-modal');
      const previewTable = modal2?.querySelector('.pivot-live-preview table');
      const previewText = previewTable?.textContent ?? '';
      const previewHasHeader = previewText.includes('求和项:销售额') && previewText.includes('列标签') && previewText.includes('总计');
      const createBtn = [...(modal2?.querySelectorAll('.modal-actions button') ?? [])].find(b => b.textContent === '创建');
      if (!createBtn) return { error: '创建按钮未找到', okRow, okCol, okVal };
      const createDisabled = createBtn.disabled;
      createBtn.click();
      let sheetName = null;
      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 250));
        sheetName = S.api.getActiveWorkbook().getActiveSheet().getSheetName();
        if ((sheetName || '').startsWith('数据透视表')) break;
      }
      const closed = !document.querySelector('.pivot-modal');
      const doc = S.docs().find(d => d.name === '透视创建.xlsx');
      const dirty = !!doc?.dirty;
      // 静态区抽查（单行字段：表头 2 行 = 值标题|列标签 + 行标签|列项|总计）
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      const cells = { a1: g('A1'), b1: g('B1'), a2: g('A2'), b2: g('B2'), a3: g('A3'), d3: g('D3'), a4: g('A4'), d4: g('D4'), a5: g('A5'), d5: g('D5') };
      // Esc 关闭 → 回到源表选区 → 重开 → Esc 再关
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await new Promise(r => setTimeout(r, 300));
      const closedByEsc = !document.querySelector('.pivot-modal');
      const wb2 = S.api.getActiveWorkbook();
      const srcWs = wb2.getSheetByName(srcName);
      wb2.setActiveSheet(srcWs);
      srcWs.setActiveRange(srcWs.getRange(0, 0, rows.length, 4));
      await new Promise(r => setTimeout(r, 300));
      btn.click();
      await new Promise(r => setTimeout(r, 400));
      const reopened = !!document.querySelector('.pivot-modal');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await new Promise(r => setTimeout(r, 300));
      const reclosed = !document.querySelector('.pivot-modal');
      return { emptyPreview, okRow, okCol, okVal, numChip, previewHasHeader, createDisabled, closed, sheetName, dirty, cells, closedByEsc, reopened, reclosed };
    })()""")
    if isinstance(r, dict) and r.get("error"):
        check(False, f"透视创建弹窗用例失败: {r}")
    elif isinstance(r, dict):
        check(r.get("emptyPreview"), "透视弹窗：未配置时预览为空态")
        check(r.get("numChip", -1) >= 0, f"透视弹窗：数值列芯片有 num 标识（index {r.get('numChip')}）")
        check(r.get("okRow") and r.get("okCol") and r.get("okVal"), f"透视弹窗：行/列/值字段配置成功（{r.get('okRow')}/{r.get('okCol')}/{r.get('okVal')}）")
        check(r.get("previewHasHeader"), f"透视弹窗：预览含表头（求和项:销售额 / 列标签 / 总计）: {str(r.get('previewHasHeader'))}")
        check(r.get("createDisabled") is False, "透视弹窗：配置齐全后创建按钮可点")
        check(r.get("closed"), "透视创建：确认后弹窗关闭")
        check(str(r.get("sheetName") or "").startswith("数据透视表"), f"透视创建：新工作表出现（{r.get('sheetName')}）")
        check(r.get("dirty"), "透视创建：文档标记未保存（PB-4 补 dirty/toast）")
        c = r.get("cells") or {}
        check(c.get("a1") == "求和项:销售额" and c.get("b1") == "列标签", f"透视创建：静态区表头两格（{c.get('a1')} | {c.get('b1')}）")
        check(c.get("a2") == "行标签" and c.get("b2") == "Q1", f"透视创建：第二行行标签 + 列项（{c.get('a2')} | {c.get('b2')}）")
        check(c.get("a3") == "东区" and c.get("d3") == "610", f"透视创建：东区行小计 610（{c.get('a3')} / {c.get('d3')}）")
        check(c.get("a4") == "西区" and c.get("d4") == "450", f"透视创建：西区行 450（{c.get('a4')} / {c.get('d4')}）")
        check(c.get("a5") == "总计" and c.get("d5") == "1060", f"透视创建：总计行 1060（{c.get('a5')} / {c.get('d5')}）")
        check(r.get("closedByEsc"), "透视弹窗：Esc 可关闭")
        check(r.get("reopened") and r.get("reclosed"), "透视弹窗：可重开并可再关")
        doc2 = evalexpr("""(async () => {
          const S = window.__SHEETPI__;
          const doc = S.docs().find(d => d.name === '透视创建.xlsx');
          if (!doc) return { gone: true };
          const p = S.closeDoc(doc.key);
          await new Promise(r => setTimeout(r, 300));
          const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
          discard?.click();
          await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
          return { gone: !S.docs().find(d => d.name === '透视创建.xlsx') };
        })()""")
        check(bool(doc2.get("gone")), "透视创建：用例文档清理（不保存关闭）")
    else:
        check(False, f"透视创建弹窗用例异常: {r}")

    # 15.7c4 透视任务链路（PB-7）：加载 F1 夹具 → runTask("pivot-create") → 新表静态值 → pivot-list → 另存抓下载 → 回读部件
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      let fb;
      try { fb = await fetch('/test-assets/pivot/F1.xlsx'); } catch (e) { return { missing: true, err: String(e) }; }
      if (!fb.ok) return { missing: true, status: fb.status };
      const buf = await fb.arrayBuffer();
      const snap = await S.xlsxToSnapshot(buf);
      await S.loadSnapshot(snap, '透视任务.xlsx', null);
      await new Promise(r => setTimeout(r, 900));
      const created = await S.runTask('pivot-create', {
        sheet: '订单明细', rows: ['区域'], cols: ['季度'],
        values: [{ field: '销售额', agg: 'sum' }], name: 'PivotTablePB7',
      });
      await new Promise(r => setTimeout(r, 400));
      const sheetName = S.api.getActiveWorkbook().getActiveSheet().getSheetName();
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      const cells = { a1: g('A1'), b1: g('B1'), a2: g('A2'), b2: g('B2'), f2: g('F2'), a6: g('A6'), f6: g('F6') };
      const list = await S.runTask('pivot-list', {});
      const item = (list.pivots || []).find(p => p.name === created.created);
      const listMeta = item ? { origin: item.origin, hostSheet: item.hostSheet, sourceSheet: item.sourceSheet, sourceRef: item.sourceRef, rows: item.rows, cols: item.cols, values: item.values } : null;
      // 另存（无文件系统权限 → 浏览器下载路径）→ 抓 blob → 浏览器内解包回读 + 整包自检
      try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
      let captured = null;
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
      const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
      saveBtn?.click();
      await new Promise(r => setTimeout(r, 600));
      const modalText = document.querySelector('.modal-mask .modal-hint')?.textContent ?? '';
      const okBtn = document.querySelector('.modal-mask .modal-actions button.primary') || document.querySelector('.modal-mask .modal-actions button:last-child');
      okBtn?.click();
      for (let i = 0; i < 60 && !captured; i++) await new Promise(r => setTimeout(r, 250));
      URL.createObjectURL = origCreate;
      let bytesLen = 0, zipChecks = null;
      if (captured) {
        const ab = await captured.arrayBuffer();
        bytesLen = ab.byteLength;
        for (let i = 0; i < 40 && !(S.JSZip && S.checkPivotPackage); i++) await new Promise(r => setTimeout(r, 250));
        if (!S.JSZip || !S.checkPivotPackage) return { missing: false, noHooks: true, bytesLen };
        const zip = await S.JSZip.loadAsync(ab);
        const names = Object.keys(zip.files);
        const ptNames = names.filter(n => /^xl\/pivotTables\/pivotTable\d+\.xml$/.test(n)).sort();
        const cdNames = names.filter(n => /^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/.test(n));
        const recNames = names.filter(n => n.startsWith('xl/pivotCache/pivotCacheRecords'));
        const ptXmls = {};
        for (const n of ptNames) ptXmls[n] = await zip.file(n).async('string');
        const cds = [];
        for (const n of cdNames) cds.push(await zip.file(n).async('string'));
        const errors = await S.checkPivotPackage(zip);
        const newPart = Object.values(ptXmls).find(x => x.includes('name="PivotTablePB7"')) ?? '';
        zipChecks = {
          ptCount: ptNames.length,
          importedKept: Object.values(ptXmls).some(x => x.includes('name="PivotTable1"')),
          newFound: !!newPart,
          newCompact: newPart.includes('outline="1"') && newPart.includes('outlineData="1"'),
          cdCount: cdNames.length,
          allRefresh: cds.length > 0 && cds.every(x => x.includes('refreshOnLoad="1"')),
          allSaveData0: cds.length > 0 && cds.every(x => x.includes('saveData="0"')),
          recordsCount: recNames.length,
          checkErrors: errors,
        };
      }
      const listAfter = await S.runTask('pivot-list', {});
      const itemAfter = (listAfter.pivots || []).find(p => p.name === created.created);
      const originAfter = itemAfter ? itemAfter.origin : null;
      const doc = S.docs().find(d => d.name === '透视任务.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { missing: false, created: created.created, retSheet: created.sheet, tableRows: created.tableRows, tableCols: created.tableCols, undoable: created.undoable, sheetName, cells, listMeta, modalText, bytesLen, zipChecks, originAfter };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"透视任务用例需要先生成夹具 public/test-assets/pivot/F1.xlsx（{r}）")
    elif isinstance(r, dict) and r.get("noHooks"):
        check(False, f"透视任务：调试钩子 JSZip/checkPivotPackage 未就绪（{r}）")
    elif isinstance(r, dict):
        check(r.get("created") == "PivotTablePB7", f"透视任务：pivot-create 回执名称（{r.get('created')}）")
        check(str(r.get("retSheet") or "").startswith("数据透视表") and str(r.get("sheetName") or "").startswith("数据透视表"), f"透视任务：新工作表出现（{r.get('retSheet')} / {r.get('sheetName')}）")
        check(int(r.get("tableRows") or 0) == 6 and int(r.get("tableCols") or 0) == 6, f"透视任务：回执尺寸 6×6（{r.get('tableRows')}×{r.get('tableCols')}）")
        check(bool(r.get("undoable")), "透视任务：回执 undoable")
        c = r.get("cells") or {}
        check(c.get("a1") == "求和项:销售额" and c.get("b1") == "列标签", f"透视任务：表头（{c.get('a1')} | {c.get('b1')}）")
        check(c.get("a2") == "行标签" and c.get("b2") == "Q1" and c.get("f2") == "总计", f"透视任务：行标签行 + 列项 + 总计列（{c.get('a2')} | {c.get('b2')} | {c.get('f2')}）")
        check(c.get("a6") == "总计" and c.get("f6") == "622739", f"透视任务：总计行 622739（{c.get('a6')} / {c.get('f6')}）")
        lm = r.get("listMeta") or {}
        check(lm.get("origin") == "session" and lm.get("hostSheet") == "数据透视表", f"透视任务：pivot-list 返回新建透视表（origin={lm.get('origin')} host={lm.get('hostSheet')}）")
        check(lm.get("sourceSheet") == "订单明细" and lm.get("sourceRef") == "A1:D121", f"透视任务：pivot-list 源区域（{lm.get('sourceSheet')}!{lm.get('sourceRef')}）")
        check(lm.get("rows") == ["区域"] and lm.get("cols") == ["季度"], f"透视任务：pivot-list 行列字段（{lm.get('rows')} / {lm.get('cols')}）")
        vs = (lm.get("values") or [{}])[0]
        check(vs.get("caption") == "求和项:销售额", f"透视任务：pivot-list 值字段标题（{vs.get('caption')}）")
        check("下载" in str(r.get("modalText")), f"透视任务：另存走浏览器下载提示: {r.get('modalText')!r}")
        zc = r.get("zipChecks") or {}
        check(bool(r.get("bytesLen")), f"透视任务：另存触发下载（{r.get('bytesLen')} 字节）")
        check(zc.get("ptCount") == 2, f"透视任务：输出含 2 个 pivotTable 部件（F1 导入 + 新建，{zc.get('ptCount')}）")
        check(zc.get("importedKept"), "透视任务：F1 导入透视表部件原样保留")
        check(zc.get("newFound"), "透视任务：新建 PivotTablePB7 部件存在")
        check(zc.get("newCompact"), "透视任务：新建部件为紧凑布局属性")
        check(zc.get("cdCount") == 2, f"透视任务：输出含 2 个缓存定义（{zc.get('cdCount')}）")
        check(zc.get("allRefresh"), "透视任务：缓存定义带 refreshOnLoad=1")
        check(zc.get("allSaveData0"), "透视任务：缓存定义 saveData=0")
        check(zc.get("recordsCount") == 0, f"透视任务：不写 records（{zc.get('recordsCount')}）")
        check(zc.get("checkErrors") == [], f"透视任务：checkPivotPackage 过（{zc.get('checkErrors')}）")
        check(r.get("originAfter") == "imported", f"透视任务：保存后 pivot-list 仍返回该表（origin={r.get('originAfter')}，会话记录已清、走 A 保真）")
    else:
        check(False, f"透视任务用例异常: {r}")

    # 15.7c5 导入透视表 + 会话新建共存（PB-7）：加载 F3 → runTask("pivot-create") → 两张并存 → 另存 → 回读两套部件
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      let fb;
      try { fb = await fetch('/test-assets/pivot/F3.xlsx'); } catch (e) { return { missing: true, err: String(e) }; }
      if (!fb.ok) return { missing: true, status: fb.status };
      const buf = await fb.arrayBuffer();
      const snap = await S.xlsxToSnapshot(buf);
      await S.loadSnapshot(snap, '透视共存.xlsx', null);
      await new Promise(r => setTimeout(r, 900));
      const noticeText = document.querySelector('.pivot-notice')?.textContent ?? '';
      const list0 = await S.runTask('pivot-list', {});
      const importedItem = (list0.pivots || []).find(p => p.origin === 'imported');
      const importedName = importedItem ? importedItem.name : null;
      const created = await S.runTask('pivot-create', { sheet: '订单明细', rows: ['产品'], values: [{ field: '销售额', agg: 'count' }] });
      await new Promise(r => setTimeout(r, 400));
      const sheetName = S.api.getActiveWorkbook().getActiveSheet().getSheetName();
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      const cells = { a1: g('A1'), b1: g('B1'), a6: g('A6'), b6: g('B6') };
      const list1 = await S.runTask('pivot-list', {});
      const names1 = (list1.pivots || []).map(p => ({ origin: p.origin, name: p.name }));
      // 另存 → 抓下载 → 回读：两套部件、接线齐全、整包自检过
      try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
      let captured = null;
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
      const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
      saveBtn?.click();
      await new Promise(r => setTimeout(r, 600));
      const okBtn = document.querySelector('.modal-mask .modal-actions button.primary') || document.querySelector('.modal-mask .modal-actions button:last-child');
      okBtn?.click();
      for (let i = 0; i < 60 && !captured; i++) await new Promise(r => setTimeout(r, 250));
      URL.createObjectURL = origCreate;
      let bytesLen = 0, zipChecks = null;
      if (captured) {
        const ab = await captured.arrayBuffer();
        bytesLen = ab.byteLength;
        for (let i = 0; i < 40 && !(S.JSZip && S.checkPivotPackage); i++) await new Promise(r => setTimeout(r, 250));
        if (!S.JSZip || !S.checkPivotPackage) return { missing: false, noHooks: true, bytesLen };
        const zip = await S.JSZip.loadAsync(ab);
        const names = Object.keys(zip.files);
        const ptNames = names.filter(n => /^xl\/pivotTables\/pivotTable\d+\.xml$/.test(n)).sort();
        const cdNames = names.filter(n => /^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/.test(n)).sort();
        const recNames = names.filter(n => n.startsWith('xl/pivotCache/pivotCacheRecords'));
        const pts = {};
        for (const n of ptNames) pts[n] = await zip.file(n).async('string');
        const cds = [];
        for (const n of cdNames) cds.push(await zip.file(n).async('string'));
        const errors = await S.checkPivotPackage(zip);
        const ptKeys = Object.keys(pts);
        const importedPt = ptKeys.length ? pts[ptKeys[0]] : '';
        const newPt = ptKeys.length > 1 ? pts[ptKeys[1]] : '';
        zipChecks = {
          ptCount: ptNames.length,
          importedKept: importedPt.includes('outline="1"') && importedPt.includes('outlineData="1"'),
          newHasName: newPt.includes('name="' + created.created + '"'),
          cdCount: cdNames.length,
          allRefresh: cds.length > 0 && cds.every(x => x.includes('refreshOnLoad="1"')),
          recordsCount: recNames.length,
          checkErrors: errors,
        };
      }
      const listAfter = await S.runTask('pivot-list', {});
      const namesAfter = (listAfter.pivots || []).map(p => ({ origin: p.origin, name: p.name }));
      const doc = S.docs().find(d => d.name === '透视共存.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { missing: false, noticeText, importedName, created: created.created, retSheet: created.sheet, sheetName, cells, names1, bytesLen, zipChecks, namesAfter };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"透视共存用例需要先生成夹具 public/test-assets/pivot/F3.xlsx（{r}）")
    elif isinstance(r, dict) and r.get("noHooks"):
        check(False, f"透视共存：调试钩子 JSZip/checkPivotPackage 未就绪（{r}）")
    elif isinstance(r, dict):
        check("1 个数据透视表" in str(r.get("noticeText")), f"透视共存：F3 导入提示条出现: {str(r.get('noticeText'))[:60]!r}")
        check(r.get("importedName") == "PivotTable1", f"透视共存：导入透视表名（{r.get('importedName')}）")
        check(r.get("created") == "PivotTable2", f"透视共存：新建表名避开导入名（{r.get('created')}）")
        check(str(r.get("sheetName") or "").startswith("数据透视表"), f"透视共存：新工作表出现（{r.get('sheetName')}）")
        c = r.get("cells") or {}
        check(c.get("a1") == "行标签" and c.get("b1") == "计数项:销售额", f"透视共存：单值无列字段表头（{c.get('a1')} | {c.get('b1')}）")
        check(c.get("a6") == "总计" and c.get("b6") == "120", f"透视共存：总计行计数 120（{c.get('a6')} / {c.get('b6')}）")
        n1 = r.get("names1") or []
        check(len(n1) == 2 and {x.get("name") for x in n1} == {"PivotTable1", "PivotTable2"}, f"透视共存：保存前 pivot-list 两张并存（{n1}）")
        check(bool(r.get("bytesLen")), f"透视共存：另存触发下载（{r.get('bytesLen')} 字节）")
        zc = r.get("zipChecks") or {}
        check(zc.get("ptCount") == 2, f"透视共存：输出含 2 个 pivotTable 部件（{zc.get('ptCount')}）")
        check(zc.get("importedKept"), "透视共存：导入透视表部件原样保留（紧凑布局属性在）")
        check(zc.get("newHasName"), f"透视共存：新建透视表部件 name={r.get('created')}")
        check(zc.get("cdCount") == 2, f"透视共存：输出含 2 个缓存定义（{zc.get('cdCount')}）")
        check(zc.get("allRefresh"), "透视共存：两个缓存定义都带 refreshOnLoad=1")
        check(zc.get("recordsCount") == 0, f"透视共存：不写 records（{zc.get('recordsCount')}）")
        check(zc.get("checkErrors") == [], f"透视共存：checkPivotPackage 过（{zc.get('checkErrors')}）")
        na = r.get("namesAfter") or []
        check(len(na) == 2 and all(x.get("origin") == "imported" for x in na), f"透视共存：保存后两张都走导入保真（{na}）")
    else:
        check(False, f"透视共存用例异常: {r}")

    # 15.7c6 提示条「刷新」（透视 v2 PV2-1，语义=全部刷新）：F1 加载 → pivot-create 建会话表 → 改源两格
    #   → 点提示条「刷新」→ 会话表静态区值变（导入表保持原样）→ 提示里说明导入表不支持 → 撤销一步回旧值 → 重做恢复
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      let fb;
      try { fb = await fetch('/test-assets/pivot/F1.xlsx'); } catch (e) { return { missing: true, err: String(e) }; }
      if (!fb.ok) return { missing: true, status: fb.status };
      const buf = await fb.arrayBuffer();
      const snap = await S.xlsxToSnapshot(buf);
      await S.loadSnapshot(snap, '透视刷新.xlsx', null);
      await new Promise(r => setTimeout(r, 900));
      const noticeText = document.querySelector('.pivot-notice')?.textContent ?? '';
      const noticeBtns = [...(document.querySelector('.pivot-notice')?.querySelectorAll('button') ?? [])];
      const hasRefreshBtn = noticeBtns.some(b => (b.getAttribute('class') || '').includes('pivot-refresh-btn'));
      const closeBtnFirst = noticeBtns.length > 0 && !(noticeBtns[0].getAttribute('class') || '').includes('pivot-refresh-btn');
      const created = await S.runTask('pivot-create', {
        sheet: '订单明细', rows: ['区域'], cols: ['季度'],
        values: [{ field: '销售额', agg: 'sum' }], name: 'PivotTableRefresh',
      });
      await new Promise(r => setTimeout(r, 400));
      const wb = S.api.getActiveWorkbook();
      wb.setActiveSheet?.(wb.getSheetByName(created.sheet));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      const before = { f6: g('F6') };
      const hostSheet = wb.getSheetByName('透视表');
      const gh = (a1) => String(hostSheet.getRange(a1).getDisplayValue() ?? '');
      const importedBefore = { b4: gh('B4'), b7: gh('B7') };
      // 改源两格：订单明细 D2/D3（源区域 A1:D121 的销售额列前两行）
      const ws = wb.getSheetByName('订单明细');
      const d2raw = Number(ws.getRange('D2').getValue() ?? 0);
      const d3raw = Number(ws.getRange('D3').getValue() ?? 0);
      ws.getRange(1, 3, 1, 1).setValue(12345);
      ws.getRange(2, 3, 1, 1).setValue(23456);
      await new Promise(r => setTimeout(r, 300));
      // 点提示条「刷新」
      const refreshBtn = noticeBtns.find(b => (b.getAttribute('class') || '').includes('pivot-refresh-btn'));
      refreshBtn?.click();
      let toastText = '';
      for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 250));
        const tt = document.querySelector('.toast')?.textContent ?? '';
        if (tt.includes('已按当前数据刷新')) { toastText = tt; break; }
      }
      const after = { f6: g('F6'), b4: gh('B4'), b7: gh('B7') };
      const expectedTotal = 622739 + (12345 - d2raw) + (23456 - d3raw);
      // 撤销一步 → 回旧值；重做 → 恢复新值
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const undone = { f6: g('F6') };
      try { await S.api.redo(); } catch (e) { try { S.api.redo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const redone = { f6: g('F6') };
      const doc = S.docs().find(d => d.name === '透视刷新.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { missing: false, noticeText, hasRefreshBtn, closeBtnFirst, created: created.created,
               before, after, expectedTotal, toastText, undone, redone, importedBefore };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"提示条刷新用例需要先生成夹具 public/test-assets/pivot/F1.xlsx（{r}）")
    elif isinstance(r, dict):
        check("1 个数据透视表" in str(r.get("noticeText")), f"提示条刷新：F1 导入提示条出现: {str(r.get('noticeText'))[:60]!r}")
        check("刷新" in str(r.get("noticeText")), f"提示条刷新：提示条措辞带刷新指引: {str(r.get('noticeText'))[-60:]!r}")
        check(bool(r.get("hasRefreshBtn")), "提示条刷新：「刷新」按钮出现")
        check(bool(r.get("closeBtnFirst")), "提示条刷新：关闭按钮仍是 DOM 第一位")
        check(r.get("created") == "PivotTableRefresh", f"提示条刷新：pivot-create 回执名称（{r.get('created')}）")
        b = r.get("before") or {}
        check(b.get("f6") == "622739", f"提示条刷新：刷新前总计 622739（{b.get('f6')}）")
        a = r.get("after") or {}
        try:
            totalOk = abs(float(a.get("f6") or 0) - float(r.get("expectedTotal") or 0)) < 1e-6
        except Exception:
            totalOk = False
        check(totalOk, f"提示条刷新：刷新后总计={a.get('f6')}（期望 {r.get('expectedTotal')}）")
        # PV2-2 起：导入表过转换判定后同样应用内刷新（F1 可转换），静态区随源数据更新（总计走同一条 delta；B4 是区域小计，只断言变了）
        ib = r.get("importedBefore") or {}
        try:
            ib7Ok = abs(float(a.get("b7") or 0) - (float(ib.get("b7") or 0) + float(r.get("expectedTotal") or 0) - 622739)) < 1e-6
        except Exception:
            ib7Ok = False
        check(ib7Ok, f"提示条刷新：导入表总计按新源重算（{ib.get('b7')} → {a.get('b7')}，期望 +{float(r.get('expectedTotal') or 0) - 622739:.0f}）")
        check(str(a.get("b4")) != str(ib.get("b4")), f"提示条刷新：导入表区域小计随源更新（{ib.get('b4')} → {a.get('b4')}）")
        tt = str(r.get("toastText") or "")
        check("已按当前数据刷新 2 张透视表" in tt, f"提示条刷新：toast 报刷新数量（会话表+导入表，{tt[:80]!r}）")
        u = r.get("undone") or {}
        check(u.get("f6") == "622739", f"提示条刷新：撤销一步回旧总计 622739（{u.get('f6')}）")
        rd = r.get("redone") or {}
        try:
            redoOk = abs(float(rd.get("f6") or 0) - float(r.get("expectedTotal") or 0)) < 1e-6
        except Exception:
            redoOk = False
        check(redoOk, f"提示条刷新：重做恢复新总计（{rd.get('f6')}，期望 {r.get('expectedTotal')}）")
    else:
        check(False, f"提示条刷新用例异常: {r}")

    # 15.7c7 导入透视表应用内刷新（透视 v2 PV2-2）：F1 导入 → 改源 → 点提示条「刷新」
    #   → 导入表静态区值变（与 Excel「刷新数据」同语义：值变、字段布局不变、不改写 pivotTable XML）
    #   → 数据列数字格式按列保留 → 撤销一步回旧值 → 重做恢复；
    #   不可转换表（F5-hidden-item）：刷新回执逐条原因、静态区原样；pivot-list 的 recalc 用转换器口径
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      let fb;
      try { fb = await fetch('/test-assets/pivot/F1.xlsx'); } catch (e) { return { missing: true, err: String(e) }; }
      if (!fb.ok) return { missing: true, status: fb.status };
      const buf = await fb.arrayBuffer();
      const snap = await S.xlsxToSnapshot(buf);
      await S.loadSnapshot(snap, '导入刷新.xlsx', null);
      await new Promise(r => setTimeout(r, 900));
      const wb = S.api.getActiveWorkbook();
      const hostSheet = wb.getSheetByName('透视表');
      // getValue 对带数字格式的格返回「651,321.00」这类显示串：统一剥掉千分位再转数
      const num = (a1) => { const x = hostSheet.getRange(a1).getValue(); const n = typeof x === 'number' ? x : Number(String(x ?? '').replace(/[, ]/g, '')); return Number.isFinite(n) ? n : null; };
      const b7Before = num('B7');
      // pivot-list：导入表 recalc 应为「可刷新」（转换器口径，R23）
      const list1 = await S.runTask('pivot-list', {});
      const recalc1 = (list1.pivots ?? []).map((p) => p.recalc?.supported);
      // 改源两格：订单明细 D2/D3（源区域 A1:D121 的销售额列前两行）
      const ws = wb.getSheetByName('订单明细');
      const d2raw = Number(ws.getRange('D2').getValue() ?? 0);
      const d3raw = Number(ws.getRange('D3').getValue() ?? 0);
      ws.getRange(1, 3, 1, 1).setValue(12345);
      ws.getRange(2, 3, 1, 1).setValue(23456);
      await new Promise(r => setTimeout(r, 300));
      // 数据列数字格式（R18）：清旧区前记下、写完按列回填
      try { hostSheet.getRange('B4:B7').setNumberFormat?.('#,##0.00'); } catch (e) {}
      const fmtBefore = (() => { try { return String(hostSheet.getRange('B7').getNumberFormat?.() ?? ''); } catch (e) { return String(e); } })();
      // 部件不改写检查：活引用（loadSnapshot 之后的同一份 raw.tables），刷新前后逐字节对比
      const rawTablesRef = snap.__pivotRaw?.tables ?? [];
      const rawBefore = JSON.stringify(rawTablesRef);
      // 点提示条「刷新」
      const refreshBtn = [...(document.querySelector('.pivot-notice')?.querySelectorAll('button') ?? [])]
        .find(b => (b.getAttribute('class') || '').includes('pivot-refresh-btn'));
      refreshBtn?.click();
      let toastText = '';
      for (let i = 0; i < 16; i++) {
        await new Promise(r => setTimeout(r, 250));
        const tt = document.querySelector('.toast')?.textContent ?? '';
        if (tt.includes('已按当前数据刷新')) { toastText = tt; break; }
      }
      const expectedTotal = 622739 + (12345 - d2raw) + (23456 - d3raw);
      const b7After = num('B7');
      const fmtAfter = (() => { try { return String(hostSheet.getRange('B7').getNumberFormat?.() ?? ''); } catch (e) { return String(e); } })();
      const a3After = String(hostSheet.getRange('A3').getDisplayValue() ?? '');
      const rawAfter = JSON.stringify(rawTablesRef);
      // 撤销一步 → 回旧值；重做 → 恢复新值
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const b7Undone = num('B7');
      try { await S.api.redo(); } catch (e) { try { S.api.redo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const b7Redone = num('B7');
      const fmtRedone = (() => { try { return String(hostSheet.getRange('B7').getNumberFormat?.() ?? ''); } catch (e) { return String(e); } })();
      const doc = S.docs().find(d => d.name === '导入刷新.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { missing: false, rawBefore, rawAfter, recalc1, b7Before, expectedTotal, b7After, b7Undone, b7Redone,
               fmtBefore, fmtAfter, fmtRedone, a3After, toastText };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"导入刷新用例需要先生成夹具 public/test-assets/pivot/F1.xlsx（{r}）")
    elif isinstance(r, dict):
        check(all(x is True for x in (r.get("recalc1") or [])) and len(r.get("recalc1") or []) == 1, f"导入刷新：pivot-list recalc 可刷新（转换器口径）: {r.get('recalc1')}")
        b = r.get("b7Before")
        check(b == 622739, f"导入刷新：刷新前总计 622739（{b}）")
        a = r.get("b7After")
        try:
            totalOk = a is not None and abs(float(a) - float(r.get("expectedTotal") or 0)) < 1e-6
        except Exception:
            totalOk = False
        check(totalOk, f"导入刷新：刷新后总计={a}（期望 {r.get('expectedTotal')}）")
        check(str(r.get("a3After")) == "行标签", f"导入刷新：字段布局不变（A3 仍是行标签，{r.get('a3After')}）")
        check(r.get("rawBefore") == r.get("rawAfter") and (r.get("rawBefore") or "").strip() not in ("", "[]"), f"导入刷新：pivotTable XML 未改写（raw.tables 刷新前后一致）")
        tt = str(r.get("toastText") or "")
        check("已按当前数据刷新 1 张透视表" in tt, f"导入刷新：toast 报刷新数量（{tt[:60]!r}）")
        fb = str(r.get("fmtBefore") or "")
        check("0.00" in fb, f"导入刷新：刷新前 B7 已带数字格式（设值生效，{fb}）")
        fa = str(r.get("fmtAfter") or "")
        check("#,##0.00" in fa or "0.00" in fa, f"导入刷新：数字格式按列保留（{fa}）")
        u = r.get("b7Undone")
        check(u == 622739, f"导入刷新：撤销一步回旧总计 622739（{u}）")
        rd = r.get("b7Redone")
        try:
            redoOk = rd is not None and abs(float(rd) - float(r.get("expectedTotal") or 0)) < 1e-6
        except Exception:
            redoOk = False
        check(redoOk, f"导入刷新：重做恢复新总计（{rd}，期望 {r.get('expectedTotal')}）")
        fr = str(r.get("fmtRedone") or "")
        check("0.00" in fr, f"导入刷新：重做后数字格式仍在（{fr}）")
    else:
        check(False, f"导入刷新用例异常: {r}")

    # 15.7c7b 不可转换的导入表：刷新回执逐条原因、静态区原样；pivot-list recalc=false（转换器口径）
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      let fb;
      try { fb = await fetch('/test-assets/pivot/f5/F5-hidden-item.xlsx'); } catch (e) { return { missing: true, err: String(e) }; }
      if (!fb.ok) return { missing: true, status: fb.status };
      const buf = await fb.arrayBuffer();
      const snap = await S.xlsxToSnapshot(buf);
      await S.loadSnapshot(snap, '导入只读.xlsx', null);
      await new Promise(r => setTimeout(r, 900));
      const wb = S.api.getActiveWorkbook();
      const hostSheet = wb.getSheetByName('透视表');
      const gv = (a1) => String(hostSheet.getRange(a1).getValue() ?? '');
      const before = { a4: gv('A4'), b4: gv('B4'), b7: gv('B7') };
      const list = await S.runTask('pivot-list', {});
      const recalcList = (list.pivots ?? []).map((p) => ({ o: p.origin, ok: p.recalc?.supported, reasons: (p.recalc?.reasons ?? []).map((x) => x.kind) }));
      const noticeText = document.querySelector('.pivot-notice')?.textContent ?? '';
      const refreshBtn = [...(document.querySelector('.pivot-notice')?.querySelectorAll('button') ?? [])]
        .find(b => (b.getAttribute('class') || '').includes('pivot-refresh-btn'));
      refreshBtn?.click();
      let toastText = '';
      for (let i = 0; i < 32; i++) {
        await new Promise(r => setTimeout(r, 250));
        const tt = document.querySelector('.toast')?.textContent ?? '';
        if (tt.includes('筛掉') || tt.includes('PivotTable1')) { toastText = tt; break; }
        if (i === 15) { // 中途没等到就再点一次（防偶发点击丢失）
          refreshBtn?.click();
        }
      }
      await new Promise(r => setTimeout(r, 400));
      const after = { a4: gv('A4'), b4: gv('B4'), b7: gv('B7') };
      const doc = S.docs().find(d => d.name === '导入只读.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { missing: false, before, after, recalcList, noticeText, toastText };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"导入只读用例需要先生成 F5 夹具 public/test-assets/pivot/f5/F5-hidden-item.xlsx（{r}）")
    elif isinstance(r, dict):
        check("数据透视表" in str(r.get("noticeText")) and "刷新" in str(r.get("noticeText")), f"导入只读：提示条与刷新入口在（{str(r.get('noticeText'))[:50]!r}）")
        rl = r.get("recalcList") or []
        imported = [x for x in rl if x.get("o") == "imported"]
        check(len(imported) == 1 and imported[0].get("ok") is False and "hidden-or-reordered-items" in (imported[0].get("reasons") or []),
              f"导入只读：pivot-list recalc=false + 原因 kind（{rl}）")
        b, a = r.get("before") or {}, r.get("after") or {}
        check(b == a and (b.get("b4") or "") != "", f"导入只读：静态区原样（{b.get('b4')}/{b.get('b7')} → {a.get('b4')}/{a.get('b7')}）")
        tt = str(r.get("toastText") or "")
        check("筛掉" in tt and "PivotTable1" in tt, f"导入只读：toast 逐条原因（{tt[:90]!r}）")
    else:
        check(False, f"导入只读用例异常: {r}")

    # 透视 v2 PV2-3 公共小工具：空白文档 + 自造 4 列数据 + runTask 建会话透视表
    PV2_DATA_JS = """
      const rows = [
        ['区域', '产品', '季度', '销售额'],
        ['东区', '甲', 'Q1', 100], ['东区', '乙', 'Q2', 200], ['东区', '甲', 'Q1', 50],
        ['西区', '甲', 'Q1', 70], ['西区', '乙', 'Q2', 80], ['西区', '甲', 'Q2', 150],
        ['东区', '乙', 'Q2', 30], ['西区', '乙', 'Q1', 60], ['东区', '甲', 'Q2', 120],
        ['西区', '甲', 'Q1', 90], ['东区', '乙', 'Q1', 110],
      ];
      ws.getRange(0, 0, rows.length, 4).setValues(rows);
      await new Promise(r => setTimeout(r, 500));
    """
    PV2_PANEL_JS = """
      const panel = document.querySelector('.pivot-field-panel');
      const panelName = panel?.getAttribute('data-pivot') ?? '';
      const chips = [...(panel?.querySelectorAll('.field-chip-btn') ?? [])];
      const pick = async (chip, item) => {
        chip.click();
        await new Promise(r => setTimeout(r, 260));
        const pops = [...document.querySelectorAll('.popover')];
        const pop = pops[pops.length - 1];
        const target = pop ? [...pop.querySelectorAll('button')].find(e => e.textContent === item) : null;
        if (!target) return false;
        target.click();
        await new Promise(r => setTimeout(r, 260));
        return true;
      };
      const panelBtn = async (text) => {
        const target = [...(document.querySelector('.pivot-field-panel')?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === text);
        return target ?? null;
      };
    """


    # 15.8a1 选中工具条 + 字段面板（PV2-3）：选区命中会话透视表浮现工具条 → 打开面板
    #   → 菜单把「季度」从列区挪到行区（草稿，画布不动）→ 应用 → 静态区重排 → 撤销回改前 → 重做
    #   → 保存抓下载 → 回读部件字段轴与静态区一致
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      const snap0 = await S.getSnapshot();
      const { __pivotDefs: _d0, __pivotUnitId: _u0, __pivots: _p0, __pivotRaw: _r0, __pivotEdited: _e0, ...snap } = snap0;
      await S.loadSnapshot({ ...snap, id: 'pv2a-' + Date.now() }, '透视面板.xlsx', null);
      await new Promise(r => setTimeout(r, 600));
      const wb = S.api.getActiveWorkbook();
      const ws = wb.getActiveSheet();
      const srcName = ws.getSheetName();
""" + PV2_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:D12', rows: ['区域'], cols: ['季度'],
        values: [{ field: '销售额', agg: 'sum' }], name: 'PivotTablePV2A',
      });
      await new Promise(r => setTimeout(r, 500));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      const before = { a1: g('A1'), b1: g('B1'), a2: g('A2'), d5: g('D5') };
      // 选中透视表内（A1）→ 工具条出现
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const bar = document.querySelector('.pivot-sel-bar');
      const barName = bar?.getAttribute('data-pivot') ?? '';
      const barBtns = bar ? [...bar.querySelectorAll('button')].map(b => b.textContent) : [];
      // 选中透视表外（F20）→ 工具条消失
      ps.setActiveRange(ps.getRange(19, 5, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const barOutGone = !document.querySelector('.pivot-sel-bar');
      // 回到表内 → 打开字段面板
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const entry = [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板');
      entry?.click();
      await new Promise(r => setTimeout(r, 500));
""" + PV2_PANEL_JS + """
      // 草稿：季度（chips[2]）从列区挪到行区——画布必须不动
      const okMove = chips.length >= 3 ? await pick(chips[2], '行字段') : false;
      await new Promise(r => setTimeout(r, 400));
      const draftCanvas = { a1: g('A1'), d5: g('D5') };
      const previewText = panel?.querySelector('.pivot-live-preview')?.textContent ?? '';
      const previewHasDraft = previewText.includes('Q1') && previewText.includes('东区');
      // 应用
      const applyBtn = await panelBtn('确定');
      const applyOk = !!applyBtn && !applyBtn.disabled;
      applyBtn?.click();
      let appliedToast = '';
      for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 250));
        const tt = document.querySelector('.toast')?.textContent ?? '';
        if (tt.includes('已更新透视表')) { appliedToast = tt; break; }
      }
      await new Promise(r => setTimeout(r, 400));
      const panelClosed = !document.querySelector('.pivot-field-panel');
      const after = { a1: g('A1'), b1: g('B1'), a2: g('A2'), b2: g('B2'), a5: g('A5'), b5: g('B5'), a8: g('A8'), b8: g('B8') };
      // 撤销一步 → 回改前；重做 → 新布局
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const undone = { a1: g('A1'), d5: g('D5') };
      try { await S.api.redo(); } catch (e) { try { S.api.redo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const redone = { a1: g('A1') };
      // 保存抓下载 → 回读部件（字段轴与新静态区一致）
      try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
      let captured = null;
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
      const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
      saveBtn?.click();
      await new Promise(r => setTimeout(r, 600));
      const okBtn = document.querySelector('.modal-mask .modal-actions button.primary') || document.querySelector('.modal-mask .modal-actions button:last-child');
      okBtn?.click();
      for (let i = 0; i < 60 && !captured; i++) await new Promise(r => setTimeout(r, 250));
      URL.createObjectURL = origCreate;
      let bytesLen = 0, zipChecks = null;
      if (captured) {
        const ab = await captured.arrayBuffer();
        bytesLen = ab.byteLength;
        for (let i = 0; i < 40 && !(S.JSZip && S.checkPivotPackage); i++) await new Promise(r => setTimeout(r, 250));
        if (S.JSZip && S.checkPivotPackage) {
          const zip = await S.JSZip.loadAsync(ab);
          const ptNames = Object.keys(zip.files).filter(n => /^xl\\/pivotTables\\/pivotTable\\d+\\.xml$/.test(n)).sort();
          const pt = ptNames.length ? await zip.file(ptNames[0]).async('string') : '';
          const cdNames = Object.keys(zip.files).filter(n => /^xl\\/pivotCache\\/pivotCacheDefinition\\d+\\.xml$/.test(n));
          const cd = cdNames.length ? await zip.file(cdNames[0]).async('string') : '';
          const errors = await S.checkPivotPackage(zip);
          zipChecks = {
            hasName: pt.includes('name="PivotTablePV2A"'),
            rowFields: (pt.match(/<rowFields[^>]*>[\\s\\S]*?<\\/rowFields>/) || [''])[0],
            noMinus2: !pt.includes('x="-2"'),
            dataField: (pt.match(/<dataField [^>]*>/) || [''])[0],
            locRef: (pt.match(/location ref="[^"]*"/) || [''])[0],
            refresh: cd.includes('refreshOnLoad="1"'),
            checkErrors: errors,
          };
        }
      }
      const doc = S.docs().find(d => d.name === '透视面板.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { created: created.created, before, barName, barBtns, barOutGone, panelName, okMove,
               draftCanvas, previewHasDraft, applyOk, appliedToast, panelClosed, after, undone, redone,
               bytesLen, zipChecks };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"字段面板用例异常: {r}")
    elif isinstance(r, dict):
        check(r.get("created") == "PivotTablePV2A", f"字段面板：会话表创建（{r.get('created')}）")
        b = r.get("before") or {}
        check(b.get("a1") == "求和项:销售额" and b.get("b1") == "列标签" and b.get("a2") == "行标签" and b.get("d5") == "1060", f"字段面板：改档前静态区（{b}）")
        check(r.get("barName") == "PivotTablePV2A", f"字段面板：选区命中时工具条浮现并带表名（{r.get('barName')}）")
        bb = r.get("barBtns") or []
        check("刷新" in bb and "字段面板" in bb, f"字段面板：工具条按钮 刷新/字段面板（{bb}）")
        check(bool(r.get("barOutGone")), "字段面板：选区移出后工具条消失")
        check(r.get("panelName") == "PivotTablePV2A", f"字段面板：面板打开并带表名（{r.get('panelName')}）")
        check(bool(r.get("okMove")), "字段面板：菜单把季度挪到行区成功")
        d = r.get("draftCanvas") or {}
        check(d.get("a1") == "求和项:销售额" and d.get("d5") == "1060", f"字段面板：草稿期画布不动（{d}）")
        check(bool(r.get("previewHasDraft")), "字段面板：草稿预览按新四区重算（含 Q1/东区）")
        check(bool(r.get("applyOk")), "字段面板：应用按钮可点")
        tt = str(r.get("appliedToast") or "")
        check("已更新透视表" in tt and "「数据透视表」" in tt, f"字段面板：应用后 toast（{tt[:60]!r}）")
        check(bool(r.get("panelClosed")), "字段面板：应用成功后面板关闭")
        a = r.get("after") or {}
        check(a.get("a1") == "行标签" and a.get("b1") == "求和项:销售额", f"字段面板：改档后表头（{a.get('a1')} | {a.get('b1')}）")
        check(a.get("a2") == "东区" and a.get("b2") == "610" and a.get("a5") == "西区" and a.get("b5") == "450", f"字段面板：改档后两级行小计（东区610/西区450：{a.get('a2')}·{a.get('b2')}/{a.get('a5')}·{a.get('b5')}）")
        check(a.get("a8") == "总计" and a.get("b8") == "1060", f"字段面板：改档后总计行（{a.get('a8')} | {a.get('b8')}）")
        u = r.get("undone") or {}
        check(u.get("a1") == "求和项:销售额" and u.get("d5") == "1060", f"字段面板：撤销一步回改前（{u}）")
        rd = r.get("redone") or {}
        check(rd.get("a1") == "行标签", f"字段面板：重做恢复新布局（{rd.get('a1')}）")
        zc = r.get("zipChecks") or {}
        check(bool(r.get("bytesLen")), f"字段面板：保存触发下载（{r.get('bytesLen')} 字节）")
        check(zc.get("hasName"), f"字段面板：部件 name=PivotTablePV2A（{str(zc)[:60]}）")
        check(zc.get("rowFields") == '<rowFields count="2"><field x="0"/><field x="2"/></rowFields>', f"字段面板：部件字段轴与静态区一致（rowFields={zc.get('rowFields')}）")
        check(zc.get("noMinus2"), "字段面板：单值无列字段不写 x=-2")
        df = str(zc.get("dataField") or "")
        check('name="求和项:销售额"' in df and 'subtotal="sum"' in df and 'fld="3"' in df, f"字段面板：dataField 原样（{df}）")
        check(zc.get("locRef") == 'location ref="A1:B8"', f"字段面板：location ref 按新渲染尺寸（{zc.get('locRef')}）")
        check(zc.get("refresh"), "字段面板：缓存带 refreshOnLoad=1")
        check(zc.get("checkErrors") == [], f"字段面板：checkPivotPackage 过（{zc.get('checkErrors')}）")
    else:
        check(False, f"字段面板用例异常: {r}")

    # 15.8d1 动态刷新（②）：改源一格 → 不点刷新，停约 1.5 秒透视自动重算
    #   → 面板开成右侧边栏（.pivot-dock），实时改档、折叠/展开、Esc 关闭
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      const snap0 = await S.getSnapshot();
      const { __pivotDefs: _d0, __pivotUnitId: _u0, __pivots: _p0, __pivotRaw: _r0, __pivotEdited: _e0, ...snap } = snap0;
      await S.loadSnapshot({ ...snap, id: 'pv2d1-' + Date.now() }, '透视动态刷新.xlsx', null);
      await new Promise(r => setTimeout(r, 600));
      const wb = S.api.getActiveWorkbook();
      const ws = wb.getActiveSheet();
      const srcName = ws.getSheetName();
""" + PV2_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:D12', rows: ['区域'], cols: ['季度'],
        values: [{ field: '销售额', agg: 'sum' }], name: 'PivotTablePV2D',
      });
      await new Promise(r => setTimeout(r, 500));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      const beforeTotal = g('D5');
      const wbIdNow = S.api.getActiveWorkbook().getId?.() ?? '';
      const listNow = await S.runTask('pivot-list', {});
      // ② 改源一格（销售额首行 100 → 200）：不点刷新按钮，停约 1.5 秒透视应自动重算
      const wsFresh = S.api.getActiveWorkbook().getSheetByName(srcName);
      wsFresh.getRange(1, 3, 1, 1).setValue(200);
      let autoRefreshed = false;
      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 250));
        if (g('D5') === '1160') { autoRefreshed = true; break; }
      }
      const doc = S.docs().find(d => d.name === '透视动态刷新.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { created: created.created, beforeTotal, autoRefreshed, afterTotal: g('D5') };
    })()""")
    if isinstance(r, dict):
        check(r.get("created") == "PivotTablePV2D", f"动态刷新：会话表创建（{r.get('created')}）")
        check(r.get("beforeTotal") == "1060", f"动态刷新：改源前总计 1060（{r.get('beforeTotal')}）")
        check(bool(r.get("autoRefreshed")), f"动态刷新：改源停约 1.5 秒自动重算（D5 1060→1160，实际 {r.get('afterTotal')}）")
    else:
        check(False, f"动态刷新/侧栏用例异常: {r}")

    # 15.8d2 画布原生排序/筛选（④）：选行标签格 → 工具条出 升序/降序/筛选
    #   → 降序即重排（一个撤销步骤）→ 筛选弹值清单 → 只勾东区 → 西区行消失 → 撤销恢复
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      const snap0 = await S.getSnapshot();
      const { __pivotDefs: _d0, __pivotUnitId: _u0, __pivots: _p0, __pivotRaw: _r0, __pivotEdited: _e0, ...snap } = snap0;
      await S.loadSnapshot({ ...snap, id: 'pv2d2-' + Date.now() }, '透视画布排序.xlsx', null);
      await new Promise(r => setTimeout(r, 600));
      const wb = S.api.getActiveWorkbook();
      const ws = wb.getActiveSheet();
      const srcName = ws.getSheetName();
""" + PV2_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:D12', rows: ['区域'], cols: ['季度'],
        values: [{ field: '销售额', agg: 'sum' }], name: 'PivotTablePV2E',
      });
      await new Promise(r => setTimeout(r, 500));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      // 选行标签格（A3=东区叶行）→ 工具条出排序/筛选
      ps.setActiveRange(ps.getRange(2, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const bar = document.querySelector('.pivot-sel-bar');
      const labelOps = !!bar?.querySelector('.pivot-bar-label-ops');
      const descBtn = [...(bar?.querySelectorAll('[data-pivot-sort]') ?? [])].find(b => b.textContent === '降序');
      const sortBtnCount = bar ? bar.querySelectorAll('[data-pivot-sort]').length : 0;
      const filterBtn = bar?.querySelector('[data-pivot-filter]');
      // 降序 → 西区行到前面
      descBtn?.click();
      let descApplied = false;
      for (let i = 0; i < 16; i++) {
        await new Promise(r => setTimeout(r, 250));
        if (g('A3') === '西区') { descApplied = true; break; }
      }
      await new Promise(r => setTimeout(r, 300));
      const descOn = [...(bar?.querySelectorAll('[data-pivot-sort]') ?? [])].find(b => b.textContent === '降序')?.getAttribute('data-pivot-sort') === 'on';
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const undoneAsc = g('A3') === '东区';
      // 筛选：值清单只留东区
      filterBtn?.click();
      await new Promise(r => setTimeout(r, 400));
      const pop = [...document.querySelectorAll('.popover')].pop();
      const westBox = pop?.querySelector('label[data-filter-item="西区"] input');
      westBox?.click();
      await new Promise(r => setTimeout(r, 200));
      pop?.querySelector('[data-testid="pivot-label-filter-ok"]')?.click();
      let filterApplied = false;
      for (let i = 0; i < 16; i++) {
        await new Promise(r => setTimeout(r, 250));
        if (g('A4') === '总计' && g('D4') === '610') { filterApplied = true; break; }
      }
      await new Promise(r => setTimeout(r, 300));
      const filterOn = filterBtn?.getAttribute('data-pivot-filter') === 'on';
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const undoneBack = g('A4') === '西区';
      const doc = S.docs().find(d => d.name === '透视画布排序.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { created: created.created, labelOps, sortBtnCount, hasFilterBtn: !!filterBtn, descApplied, descOn, undoneAsc, filterApplied, filterOn, undoneBack };
    })()""")
    if isinstance(r, dict):
        check(r.get("created") == "PivotTablePV2E", f"画布排序：会话表创建（{r.get('created')}）")
        check(bool(r.get("labelOps")), "画布排序：选行标签格工具条出排序/筛选组")
        check(r.get("sortBtnCount") == 2, f"画布排序：升序/降序两颗按钮（{r.get('sortBtnCount')}）")
        check(bool(r.get("hasFilterBtn")), "画布排序：筛选入口在")
        check(bool(r.get("descApplied")), "画布排序：降序实时重排（A3=西区）")
        check(bool(r.get("descOn")), "画布排序：降序按钮高亮（data-pivot-sort=on）")
        check(bool(r.get("undoneAsc")), "画布排序：撤销一步回升序（A3=东区）")
        check(bool(r.get("filterApplied")), "画布筛选：只勾东区实时生效（西区行消失、总计 610）")
        check(bool(r.get("filterOn")), "画布筛选：筛选入口高亮（data-pivot-filter=on）")
        check(bool(r.get("undoneBack")), "画布筛选：撤销一步恢复西区行")
    else:
        check(False, f"画布排序/筛选用例异常: {r}")



    # 15.8a2 改档用例：四区回填 / 角色互换 / 取消与 Esc 丢弃草稿 / 改聚合（芯片下拉）→ 重排 → 撤销回原 → 再应用
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      const snap0 = await S.getSnapshot();
      const { __pivotDefs: _d0, __pivotUnitId: _u0, __pivots: _p0, __pivotRaw: _r0, __pivotEdited: _e0, ...snap } = snap0;
      await S.loadSnapshot({ ...snap, id: 'pv2b-' + Date.now() }, '透视面板2.xlsx', null);
      await new Promise(r => setTimeout(r, 600));
      const wb = S.api.getActiveWorkbook();
      const ws = wb.getActiveSheet();
      const srcName = ws.getSheetName();
""" + PV2_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:D12', rows: ['区域'], cols: ['季度'],
        values: [{ field: '销售额', agg: 'sum' }], name: 'PivotTablePV2B',
      });
      await new Promise(r => setTimeout(r, 500));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const entry = [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板');
      entry?.click();
      await new Promise(r => setTimeout(r, 500));
""" + PV2_PANEL_JS + """
      // 回填：当前四区（区域=行、季度=列）在芯片徽标上可见
      const chipText = (i) => chips[i]?.textContent ?? '';
      const backfill = { rowOnCol0: chipText(0).includes('行') && !chipText(0).includes('列'), colOnChip2: chipText(2).includes('列') && !chipText(2).includes('行') };
      // 角色互换草稿：季度→行区、区域→列区；画布不动
      const mv1 = await pick(chips[2], '行字段');
      const mv2 = await pick(chips[0], '列字段');
      await new Promise(r => setTimeout(r, 400));
      const draftCanvas = { a1: g('A1'), d5: g('D5') };
      // 取消：丢弃草稿
      const cancelBtn = await panelBtn('取消');
      cancelBtn?.click();
      await new Promise(r => setTimeout(r, 400));
      const panelClosedOnCancel = !document.querySelector('.pivot-field-panel');
      const canvasAfterCancel = { a1: g('A1'), d5: g('D5') };
      // 重开面板：四区仍是原配置（草稿已被丢弃）
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const entry2 = [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板');
      entry2?.click();
      await new Promise(r => setTimeout(r, 500));
      const chips2 = [...(document.querySelector('.pivot-field-panel')?.querySelectorAll('.field-chip-btn') ?? [])];
      const backfill2 = { rowOnCol0: (chips2[0]?.textContent ?? '').includes('行'), colOnChip2: (chips2[2]?.textContent ?? '').includes('列') };
      // 在重开的面板里再做一次角色互换（季度→行、区域→列），并把值芯片的聚合下拉改成 max，一起应用
      const mv3 = await pick(chips2[2], '行字段');
      const mv4 = await pick(chips2[0], '列字段');
      const sel = document.querySelector('.pivot-field-panel .pivot-agg-select');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
      setter.call(sel, 'max');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 400));
      const applyBtn = [...(document.querySelector('.pivot-field-panel')?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === '确定' && !b.disabled);
      applyBtn?.click();
      await new Promise(r => setTimeout(r, 800));
      const after = { a1: g('A1'), b1: g('B1'), a2: g('A2'), b2: g('B2'), a3: g('A3'), b3: g('B3'), c3: g('C3'), d3: g('D3'), d5: g('D5') };
      // 撤销回原 → 重做再应用
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const undone = { a1: g('A1'), b3: g('B3') };
      try { await S.api.redo(); } catch (e) { try { S.api.redo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const redone = { a1: g('A1'), b3: g('B3') };
      // Esc 丢弃草稿：产品加进列区（草稿），Esc 关面板，画布不动
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const entry3 = [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板');
      entry3?.click();
      await new Promise(r => setTimeout(r, 500));
      const chips3 = [...(document.querySelector('.pivot-field-panel')?.querySelectorAll('.field-chip-btn') ?? [])];
      const draftAdd = await pick(chips3[1], '列字段');
      await new Promise(r => setTimeout(r, 300));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await new Promise(r => setTimeout(r, 400));
      const panelClosedOnEsc = !document.querySelector('.pivot-field-panel');
      const canvasAfterEsc = { a1: g('A1'), d5: g('D5') };
      const doc = S.docs().find(d => d.name === '透视面板2.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { created: created.created, backfill, mv1, mv2, draftCanvas, panelClosedOnCancel, canvasAfterCancel,
               backfill2, mv3, mv4, after, undone, redone, draftAdd, panelClosedOnEsc, canvasAfterEsc };
    })()""")
    if isinstance(r, dict):
        check(r.get("created") == "PivotTablePV2B", f"改档：会话表创建（{r.get('created')}）")
        bf = r.get("backfill") or {}
        check(bf.get("rowOnCol0") and bf.get("colOnChip2"), f"改档：面板四区按当前 spec 回填（{bf}）")
        check(bool(r.get("mv1")) and bool(r.get("mv2")), f"改档：角色互换两次菜单操作成功（{r.get('mv1')}/{r.get('mv2')}）")
        d = r.get("draftCanvas") or {}
        check(d.get("a1") == "求和项:销售额" and d.get("d5") == "1060", f"改档：互换草稿期画布不动（{d}）")
        check(bool(r.get("panelClosedOnCancel")), "改档：取消关闭面板")
        cc = r.get("canvasAfterCancel") or {}
        check(cc.get("a1") == "求和项:销售额" and cc.get("d5") == "1060", f"改档：取消丢弃草稿、画布不变（{cc}）")
        bf2 = r.get("backfill2") or {}
        check(bf2.get("rowOnCol0") and bf2.get("colOnChip2"), f"改档：重开面板仍是原四区（草稿已丢弃）（{bf2}）")
        check(bool(r.get("mv3")) and bool(r.get("mv4")), f"改档：重开面板后的互换操作成功（{r.get('mv3')}/{r.get('mv4')}）")
        a = r.get("after") or {}
        check(a.get("a1") == "最大值项:销售额" and a.get("b1") == "列标签", f"改档：互换+改聚合后值标题重生成（{a.get('a1')} | {a.get('b1')}）")
        check(a.get("a2") == "行标签" and a.get("b2") == "东区" and a.get("a3") == "Q1", f"改档：行列互换后表头（{a.get('a2')} | {a.get('b2')} / {a.get('a3')}）")
        check(a.get("b3") == "110" and a.get("c3") == "90" and a.get("d3") == "110", f"改档：Q1 行按最大值重排（东区110/西区90/总计110：{a.get('b3')}/{a.get('c3')}/{a.get('d3')}）")
        check(a.get("d5") == "200", f"改档：总计=200（{a.get('d5')}）")
        u = r.get("undone") or {}
        check(u.get("a1") == "求和项:销售额" and u.get("b3") == "260", f"改档：撤销回原（{u}）")
        rd = r.get("redone") or {}
        check(rd.get("a1") == "最大值项:销售额" and rd.get("b3") == "110", f"改档：重做再应用（{rd}）")
        check(bool(r.get("draftAdd")), "改档：Esc 前的草稿操作成功")
        check(bool(r.get("panelClosedOnEsc")), "改档：Esc 关闭面板")
        ce = r.get("canvasAfterEsc") or {}
        check(ce.get("a1") == "最大值项:销售额" and ce.get("d5") == "200", f"改档：Esc 丢弃草稿、画布不变（{ce}）")
    else:
        check(False, f"改档用例异常: {r}")

    # 15.8a3 值字段条目化（PV2-3 R6）：菜单给同一字段追加第二条值记录（求和 + 计数）
    #   → 草稿预览两条值标题 → 应用 → 静态区多值列（-2 落位）→ 撤销/重做
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      const snap0 = await S.getSnapshot();
      const { __pivotDefs: _d0, __pivotUnitId: _u0, __pivots: _p0, __pivotRaw: _r0, __pivotEdited: _e0, ...snap } = snap0;
      await S.loadSnapshot({ ...snap, id: 'pv2c-' + Date.now() }, '透视面板3.xlsx', null);
      await new Promise(r => setTimeout(r, 600));
      const wb = S.api.getActiveWorkbook();
      const ws = wb.getActiveSheet();
      const srcName = ws.getSheetName();
""" + PV2_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:D12', rows: ['区域'], cols: ['季度'],
        values: [{ field: '销售额', agg: 'sum' }], name: 'PivotTablePV2C',
      });
      await new Promise(r => setTimeout(r, 500));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const entry = [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板');
      entry?.click();
      await new Promise(r => setTimeout(r, 500));
""" + PV2_PANEL_JS + """
      // 同字段双聚合：销售额菜单里再点「计数」（条目化：追加一条，不替换）
      const addCount = await pick(chips[3], '计数');
      await new Promise(r => setTimeout(r, 400));
      const draftCanvas = { a1: g('A1'), d5: g('D5') };
      const valueTags = [...(document.querySelector('.pivot-field-panel')?.querySelectorAll('.value-tag') ?? [])].map(x => x.textContent);
      const previewText = document.querySelector('.pivot-field-panel .pivot-live-preview')?.textContent ?? '';
      const previewBoth = previewText.includes('求和项:销售额') && previewText.includes('计数项:销售额');
      const applyBtn = await panelBtn('确定');
      const applyOk = !!applyBtn && !applyBtn.disabled;
      applyBtn?.click();
      await new Promise(r => setTimeout(r, 800));
      const after = { a1: g('A1'), b2: g('B2'), b3: g('B3'), c3: g('C3'), b4: g('B4'), c4: g('C4'), f4: g('F4'), g4: g('G4'), a6: g('A6'), f6: g('F6'), g6: g('G6') };
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const undone = { a1: g('A1'), d5: g('D5') };
      try { await S.api.redo(); } catch (e) { try { S.api.redo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const redone = { g6: g('G6') };
      const doc = S.docs().find(d => d.name === '透视面板3.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { created: created.created, addCount, draftCanvas, valueTags, previewBoth, applyOk, after, undone, redone };
    })()""")
    if isinstance(r, dict):
        check(r.get("created") == "PivotTablePV2C", f"条目化：会话表创建（{r.get('created')}）")
        check(bool(r.get("addCount")), "条目化：菜单追加第二条值记录成功")
        d = r.get("draftCanvas") or {}
        check(d.get("a1") == "求和项:销售额" and d.get("d5") == "1060", f"条目化：草稿期画布不动（{d}）")
        vt = r.get("valueTags") or []
        check(len(vt) == 2 and all("销售额" in x for x in vt), f"条目化：值区两条芯片（{vt}）")
        check(bool(r.get("previewBoth")), "条目化：草稿预览含两条值标题（求和项 + 计数项）")
        check(bool(r.get("applyOk")), "条目化：应用按钮可点")
        a = r.get("after") or {}
        check(a.get("a1") == "求和项:销售额" and a.get("b2") == "Q1", f"条目化：改档后列项行（{a.get('a1')} | {a.get('b2')}）")
        check(a.get("b3") == "求和项:销售额" and a.get("c3") == "计数项:销售额", f"条目化：值标题行两条（{a.get('b3')} | {a.get('c3')}）")
        check(a.get("b4") == "260" and a.get("c4") == "3", f"条目化：东区Q1 求和260/计数3（{a.get('b4')}/{a.get('c4')}）")
        check(a.get("f4") == "610" and a.get("g4") == "6", f"条目化：东区小计 610/6（{a.get('f4')}/{a.get('g4')}）")
        check(a.get("a6") == "总计" and a.get("f6") == "1060" and a.get("g6") == "11", f"条目化：总计行 1060/11（{a.get('a6')}/{a.get('f6')}/{a.get('g6')}）")
        u = r.get("undone") or {}
        check(u.get("a1") == "求和项:销售额" and u.get("d5") == "1060", f"条目化：撤销一步回单值（{u}）")
        rd = r.get("redone") or {}
        check(rd.get("g6") == "11", f"条目化：重做恢复（{rd.get('g6')}）")
    else:
        check(False, f"条目化用例异常: {r}")
    # 15.7d1 导入表改档摘旧接新（透视 v2 PV2-4）：F3 导入 → 选区命中导入表浮现工具条（可转换，三按钮）
    #   → 字段面板过判定表打开 → 行区去掉「区域」（草稿画布不动）→ 应用 → 静态区重排（旧区域行清干净）
    #   → pivot-list 去重（改档过户后只列一次、origin=session）→ 保存抓下载 → 解包对账：
    #   旧部件摘除、新部件按新 spec（rowFields=[产品]）、缓存 saveData=0+refreshOnLoad=1、整包自检过
    # （非 raw 字符串：JS 里的 \\ 正则转义靠 Python 折叠成 \，与 15.8a1 的尾段拼接同口径）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      let fb;
      try { fb = await fetch('/test-assets/pivot/F3.xlsx'); } catch (e) { return { missing: true, err: String(e) }; }
      if (!fb.ok) return { missing: true, status: fb.status };
      const buf = await fb.arrayBuffer();
      const snap0 = await S.xlsxToSnapshot(buf);
      // 保留 __pivotRaw/__pivots（导入表的来源），只换新快照 id：会话 def 按 unitId 泄漏的防法（15.8a 同款）
      await S.loadSnapshot({ ...snap0, id: 'pv2d-' + Date.now() }, '导入改档.xlsx', null);
      await new Promise(r => setTimeout(r, 900));
      const wb = S.api.getActiveWorkbook();
      wb.setActiveSheet?.(wb.getSheetByName('透视表'));
      await new Promise(r => setTimeout(r, 600));
      const ps = wb.getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      const before = { a3: g('A3'), a4: g('A4'), a5: g('A5'), a21: g('A21') };
      // 选区命中导入表静态区（A3）→ 工具条浮现（origin=imported 且可转换 → 刷新/字段面板/查看）
      ps.setActiveRange(ps.getRange(2, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const bar = document.querySelector('.pivot-sel-bar');
      const barName = bar?.getAttribute('data-pivot') ?? '';
      const barBtns = bar ? [...bar.querySelectorAll('button')].map(b => b.textContent) : [];
      // 字段面板（判定表 12 条全过才放行）
      [...(bar?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板')?.click();
      await new Promise(r => setTimeout(r, 500));
      const panel = document.querySelector('.pivot-field-panel');
      const panelName = panel?.getAttribute('data-pivot') ?? '';
      const zones = [...(panel?.querySelectorAll('.pivot-zone') ?? [])];
      const rowZone = zones.find(z => z.querySelector('.pivot-zone-label')?.textContent === '行');
      const rowChipTexts = [...(rowZone?.querySelectorAll('.assign-tag') ?? [])].map(c => (c.childNodes[0]?.textContent ?? ''));
      // 草稿：行区去掉「区域」（芯片 ×）——画布必须不动
      const quChip = [...(rowZone?.querySelectorAll('.assign-tag') ?? [])].find(c => (c.childNodes[0]?.textContent ?? '') === '区域');
      quChip?.querySelector('.tag-x')?.click();
      await new Promise(r => setTimeout(r, 400));
      const draftCanvas = { a3: g('A3'), a5: g('A5') };
      // 应用
      const applyBtn = [...(panel?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === '确定');
      const applyOk = !!applyBtn && !applyBtn.disabled;
      applyBtn?.click();
      let appliedToast = '';
      for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 250));
        const tt = document.querySelector('.toast')?.textContent ?? '';
        if (tt.includes('已更新透视表')) { appliedToast = tt; break; }
      }
      await new Promise(r => setTimeout(r, 400));
      const panelClosed = !document.querySelector('.pivot-field-panel');
      const after = { a3: g('A3'), a4: g('A4'), a6: g('A6'), a10: g('A10'), a11: g('A11'), a21: g('A21') };
      // pivot-list 去重：改档过户后同一张表只列一次（origin=session），不再有 origin=imported 的旧行
      const list = await S.runTask('pivot-list', {});
      const listItems = (list?.pivots ?? []).map(p => `${p.name}:${p.origin}`);
      // 保存抓下载 → 解包对账
      try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
      let captured = null;
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
      const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
      saveBtn?.click();
      await new Promise(r => setTimeout(r, 600));
      const okBtn = document.querySelector('.modal-mask .modal-actions button.primary') || document.querySelector('.modal-mask .modal-actions button:last-child');
      okBtn?.click();
      for (let i = 0; i < 60 && !captured; i++) await new Promise(r => setTimeout(r, 250));
      URL.createObjectURL = origCreate;
      let bytesLen = 0, zipChecks = null;
      if (captured) {
        const ab = await captured.arrayBuffer();
        bytesLen = ab.byteLength;
        for (let i = 0; i < 40 && !(S.JSZip && S.checkPivotPackage); i++) await new Promise(r => setTimeout(r, 250));
        if (S.JSZip && S.checkPivotPackage) {
          const zip = await S.JSZip.loadAsync(ab);
          const ptPaths = Object.keys(zip.files).filter(n => /^xl\\/pivotTables\\/pivotTable\\d+\\.xml$/i.test(n)).sort();
          const pt = ptPaths.length ? await zip.file(ptPaths[0]).async('string') : '';
          const cdPaths = Object.keys(zip.files).filter(n => /^xl\\/pivotCache\\/pivotCacheDefinition\\d+\\.xml$/i.test(n));
          const cd = cdPaths.length ? await zip.file(cdPaths[0]).async('string') : '';
          const errors = await S.checkPivotPackage(zip);
          const wbXml = (await zip.file('xl/workbook.xml')?.async('string')) ?? '';
          zipChecks = {
            ptPaths,
            rowFields: (pt.match(/<rowFields[^>]*>[\\s\\S]*?<\\/rowFields>/) || [''])[0],
            colFields: (pt.match(/<colFields[^>]*>[\\s\\S]*?<\\/colFields>/) || [''])[0],
            locRef: (pt.match(/location ref="[^"]*"/) || [''])[0],
            ptName: (pt.match(/name="([^"]*)"/) || [])[1] ?? '',
            cdSaveRefresh: cd.includes('saveData="0"') && cd.includes('refreshOnLoad="1"'),
            wsSource: cd.includes('sheet="订单明细"'),
            cacheCount: cdPaths.length,
            wbCacheCount: (wbXml.match(/<pivotCache\\b/g) || []).length,
            checkErrors: errors,
          };
        }
      }
      const doc = S.docs().find(d => d.name === '导入改档.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { before, barName, barBtns, panelName, rowChipTexts, okMove: !!quChip, draftCanvas, applyOk,
               appliedToast, panelClosed, after, listItems, bytesLen, zipChecks };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"摘旧接新用例需要先生成 F3 夹具 public/test-assets/pivot/F3.xlsx（{r}）")
    elif isinstance(r, dict):
        b = r.get("before") or {}
        check(b.get("a3") != "" and b.get("a21") != "", f"摘旧接新：改档前导入表静态区在（A3={b.get('a3')} A21={b.get('a21')}）")
        check(r.get("barName") == "PivotTable1", f"摘旧接新：选区命中导入表时工具条浮现带表名（{r.get('barName')}）")
        bb = r.get("barBtns") or []
        check("刷新" in bb and "字段面板" in bb and "查看" in bb, f"摘旧接新：可转换导入表工具条三按钮（{bb}）")
        check(r.get("panelName") == "PivotTable1", f"摘旧接新：面板过判定表打开（{r.get('panelName')}）")
        rc = r.get("rowChipTexts") or []
        check("区域" in rc and "产品" in rc, f"摘旧接新：面板行区按导入表结构回填（{rc}）")
        check(bool(r.get("okMove")), "摘旧接新：行区「区域」芯片可移除（草稿）")
        d = r.get("draftCanvas") or {}
        check(d.get("a3") != "" and d.get("a3") == (b.get("a3") or ""), f"摘旧接新：草稿期画布不动（A3={d.get('a3')}）")
        check(bool(r.get("applyOk")), "摘旧接新：应用按钮可点")
        tt = str(r.get("appliedToast") or "")
        check("已更新透视表" in tt, f"摘旧接新：应用后 toast（{tt[:60]!r}）")
        check(bool(r.get("panelClosed")), "摘旧接新：应用成功后面板关闭")
        a = r.get("after") or {}
        check(a.get("a4") == "行标签" and a.get("a6") == "产品A", f"摘旧接新：改档后静态区按新布局（A4={a.get('a4')} A6={a.get('a6')}）")
        check(a.get("a10") != "" and a.get("a11") == "" and a.get("a21") == "", f"摘旧接新：旧区域行清干净无残迹（A10={a.get('a10')} A11={a.get('a11')} A21={a.get('a21')}）")
        li = r.get("listItems") or []
        check(len(li) == 1 and li[0] == "PivotTable1:session", f"摘旧接新：pivot-list 去重只列一次 origin=session（{li}）")
        check(bool(r.get("bytesLen")), f"摘旧接新：保存触发下载（{r.get('bytesLen')} 字节）")
        zc = r.get("zipChecks") or {}
        check(len(zc.get("ptPaths") or []) == 1 and str((zc.get("ptPaths") or [""])[0]).lower() == "xl/pivottables/pivottable1.xml", f"摘旧接新：旧部件摘除、新部件 pivotTable1.xml（{zc.get('ptPaths')}）")
        check(zc.get("rowFields") == '<rowFields count="1"><field x="1"/></rowFields>', f"摘旧接新：新部件 rowFields=[产品]（{zc.get('rowFields')}）")
        check(zc.get("colFields") == '<colFields count="2"><field x="2"/><field x="-2"/></colFields>', f"摘旧接新：colFields=[季度,-2]（{zc.get('colFields')}）")
        check(zc.get("ptName") == "PivotTable1", f"摘旧接新：新部件 name 原样（{zc.get('ptName')}）")
        check(zc.get("locRef") == 'location ref="A3:K10"', f"摘旧接新：location 按新渲染尺寸（{zc.get('locRef')}）")
        check(bool(zc.get("cdSaveRefresh")), "摘旧接新：新缓存 saveData=0 + refreshOnLoad=1")
        check(bool(zc.get("wsSource")), "摘旧接新：worksheetSource 指向源表")
        check(zc.get("cacheCount") == 1 and zc.get("wbCacheCount") == 1, f"摘旧接新：摘除表独占的旧缓存不回注（cache={zc.get('cacheCount')} wb={zc.get('wbCacheCount')}）")
        check(zc.get("checkErrors") == [], f"摘旧接新：checkPivotPackage 过（{zc.get('checkErrors')}）")
    else:
        check(False, f"摘旧接新用例异常: {r}")

    # 15.7d1b 改档撤销后保存：预检不过 → 透出「改档已失效」（R17 不再静默）、文件保留原透视表
    # （非 raw 字符串：JS 里的 \\ 正则转义靠 Python 折叠成 \，与 15.8a1 的尾段拼接同口径）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      let fb;
      try { fb = await fetch('/test-assets/pivot/F3.xlsx'); } catch (e) { return { missing: true, err: String(e) }; }
      if (!fb.ok) return { missing: true, status: fb.status };
      const buf = await fb.arrayBuffer();
      const snap0 = await S.xlsxToSnapshot(buf);
      // 保留 __pivotRaw/__pivots，只换新快照 id（与本段 15.7d1 及其它段落互不泄漏）
      await S.loadSnapshot({ ...snap0, id: 'pv2du-' + Date.now() }, '改档撤销.xlsx', null);
      await new Promise(r => setTimeout(r, 900));
      const wb = S.api.getActiveWorkbook();
      wb.setActiveSheet?.(wb.getSheetByName('透视表'));
      await new Promise(r => setTimeout(r, 600));
      const ps = wb.getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      // 打开面板 → 行区去掉「区域」→ 应用
      ps.setActiveRange(ps.getRange(2, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板')?.click();
      await new Promise(r => setTimeout(r, 500));
      const panel = document.querySelector('.pivot-field-panel');
      const rowZone = [...(panel?.querySelectorAll('.pivot-zone') ?? [])].find(z => z.querySelector('.pivot-zone-label')?.textContent === '行');
      [...(rowZone?.querySelectorAll('.assign-tag') ?? [])].find(c => (c.childNodes[0]?.textContent ?? '') === '区域')?.querySelector('.tag-x')?.click();
      await new Promise(r => setTimeout(r, 400));
      [...(panel?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === '确定')?.click();
      let applied = false;
      for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 250));
        if ((document.querySelector('.toast')?.textContent ?? '').includes('已更新透视表')) { applied = true; break; }
      }
      await new Promise(r => setTimeout(r, 400));
      const afterApply = { a4: g('A4'), a6: g('A6') };
      // 撤销一步：静态区回导入时原样
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const afterUndo = { a4: g('A4'), a6: g('A6') };
      // 保存抓下载：应出现「改档已失效」提示；文件保留原部件
      try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
      let captured = null;
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
      let invalidToast = '';
      const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
      saveBtn?.click();
      // 失效 toast 在保存预检时（对话框出现前后）就已弹出，且随后会被「已下载」toast 顶掉——
      // 边轮询 toast 边等对话框出现就点确认，150ms 级轮询才追得上
      let maskSeen = false;
      for (let i = 0; i < 80 && !captured; i++) {
        await new Promise(r => setTimeout(r, 150));
        const tt = document.querySelector('.toast')?.textContent ?? '';
        if (tt.includes('改档已失效')) invalidToast = tt;
        if (!maskSeen) {
          const mask = document.querySelector('.modal-mask .modal-actions');
          if (mask) {
            maskSeen = true;
            const ok = mask.querySelector('button.primary') || mask.querySelector('button:last-child');
            ok?.click();
          }
        }
      }
      URL.createObjectURL = origCreate;
      let bytesLen = 0, zipChecks = null;
      if (captured) {
        const ab = await captured.arrayBuffer();
        bytesLen = ab.byteLength;
        for (let i = 0; i < 40 && !(S.JSZip && S.checkPivotPackage); i++) await new Promise(r => setTimeout(r, 250));
        if (S.JSZip && S.checkPivotPackage) {
          const zip = await S.JSZip.loadAsync(ab);
          const ptPaths = Object.keys(zip.files).filter(n => /^xl\\/pivotTables\\/pivotTable\\d+\\.xml$/i.test(n)).sort();
          const pt = ptPaths.length ? await zip.file(ptPaths[0]).async('string') : '';
          const errors = await S.checkPivotPackage(zip);
          zipChecks = {
            ptPaths,
            rowFields: (pt.match(/<rowFields[^>]*>[\\s\\S]*?<\\/rowFields>/) || [''])[0],
            checkErrors: errors,
          };
        }
      }
      const doc = S.docs().find(d => d.name === '改档撤销.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { applied, afterApply, afterUndo, invalidToast, bytesLen, zipChecks };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"改档撤销用例需要先生成 F3 夹具（{r}）")
    elif isinstance(r, dict):
        check(bool(r.get("applied")), "改档撤销：先完成一次改档应用")
        aa = r.get("afterApply") or {}
        au = r.get("afterUndo") or {}
        check(aa.get("a4") == "行标签" and aa.get("a6") == "产品A" and au.get("a6") == "华北", f"改档撤销：撤销一步回原布局（应用后 A6={aa.get('a6')} → 撤销后 A6={au.get('a6')}，A4={au.get('a4')}）")
        it = str(r.get("invalidToast") or "")
        check("改档已失效" in it and "PivotTable1" in it, f"改档撤销：保存透出失效原因不再静默（{it[:70]!r}）")
        check(bool(r.get("bytesLen")), f"改档撤销：保存仍成功（{r.get('bytesLen')} 字节）")
        zc = r.get("zipChecks") or {}
        check(str(zc.get("rowFields") or "").startswith('<rowFields count="2">'), f"改档撤销：文件保留原部件（rowFields 原两字段：{zc.get('rowFields')}）")
        check(zc.get("checkErrors") == [], f"改档撤销：保留原表路径整包自检过（{zc.get('checkErrors')}）")
    else:
        check(False, f"改档撤销用例异常: {r}")


    # 15.8b1 会话表页字段（PV2-5）：带页字段创建（锚点下移到 A3、页行 A1/B1）→ 选页字段值格 B1
    #   → 工具条出原生下拉 → 选 Q1 即应用（一个撤销批次：B6 总计 1060→480）→ 撤销回 1060 → 重做
    #   → (全部) 往返 → 再选 Q1 → 保存抓下载 → 解包 pageField@item=0 + location 从 A3 起 + 整包自检
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      const snap0 = await S.getSnapshot();
      const { __pivotDefs: _d0, __pivotUnitId: _u0, __pivots: _p0, __pivotRaw: _r0, __pivotEdited: _e0, ...snap } = snap0;
      await S.loadSnapshot({ ...snap, id: 'pv2c-' + Date.now() }, '透视页字段.xlsx', null);
      await new Promise(r => setTimeout(r, 600));
      const wb = S.api.getActiveWorkbook();
      const ws = wb.getActiveSheet();
      const srcName = ws.getSheetName();
""" + PV2_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:D12', rows: ['区域'], cols: [],
        filters: ['季度'], values: [{ field: '销售额', agg: 'sum' }], name: 'PivotTablePV25',
      });
      await new Promise(r => setTimeout(r, 500));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      // 锚点下移两行：页行 A1=季度 B1=(全部)，表头 A3/B3，数据 A4/B4 起
      const before = { a1: g('A1'), b1: g('B1'), a2: g('A2'), a3: g('A3'), b3: g('B3'), a4: g('A4'), b4: g('B4'), b6: g('B6') };
      // 选中页字段值格 B1（行 0、列 1）→ 工具条带原生下拉
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const bar = document.querySelector('.pivot-sel-bar');
      const barName = bar?.getAttribute('data-pivot') ?? '';
      const sel = bar?.querySelector('.pivot-page-select') ?? null;
      const selField = sel?.getAttribute('data-pivot-page') ?? '';
      const selOptions = sel ? [...sel.querySelectorAll('option')].map((o) => o.value === '' ? '(全部)' : o.textContent) : [];
      const selValue = sel?.value ?? '';
      // 原生 setter + change 事件（React 受控 select 的标准驱动法）
      const setSelect = (el, v) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(el, v);
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      let q1Toast = '';
      if (sel) {
        setSelect(sel, 'Q1');
        for (let i = 0; i < 16; i++) {
          await new Promise(r => setTimeout(r, 250));
          const tt = document.querySelector('.toast')?.textContent ?? '';
          if (tt.includes('已更新透视表')) { q1Toast = tt; break; }
        }
      }
      await new Promise(r => setTimeout(r, 500));
      const afterQ1 = { b1: g('B1'), b4: g('B4'), b5: g('B5'), b6: g('B6') };
      // 撤销一步回 1060（静态值 + 页行一起回）；重做恢复
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const undone = { b1: g('B1'), b6: g('B6') };
      try { await S.api.redo(); } catch (e) { try { S.api.redo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const redone = { b1: g('B1'), b6: g('B6') };
      // (全部) 往返 → 回 1060；再选回 Q1（为保存解包 @item）
      const sel2 = document.querySelector('.pivot-sel-bar .pivot-page-select');
      let allOk = false, reSelOk = false;
      if (sel2) {
        setSelect(sel2, '');
        await new Promise(r => setTimeout(r, 900));
        allOk = g('B6') === '1060' && g('B1') === '(全部)';
        const sel3 = document.querySelector('.pivot-sel-bar .pivot-page-select');
        if (sel3) { setSelect(sel3, 'Q1'); await new Promise(r => setTimeout(r, 900)); reSelOk = g('B6') === '480'; }
      }
      // 保存抓下载 → 解包
      try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
      let captured = null;
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
      const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
      saveBtn?.click();
      await new Promise(r => setTimeout(r, 600));
      const okBtn = document.querySelector('.modal-mask .modal-actions button.primary') || document.querySelector('.modal-mask .modal-actions button:last-child');
      okBtn?.click();
      for (let i = 0; i < 60 && !captured; i++) await new Promise(r => setTimeout(r, 250));
      URL.createObjectURL = origCreate;
      let zipChecks = null;
      if (captured) {
        const ab = await captured.arrayBuffer();
        for (let i = 0; i < 40 && !(S.JSZip && S.checkPivotPackage); i++) await new Promise(r => setTimeout(r, 250));
        if (S.JSZip && S.checkPivotPackage) {
          const zip = await S.JSZip.loadAsync(ab);
          const ptNames = Object.keys(zip.files).filter(n => /^xl\\/pivotTables\\/pivotTable\\d+\\.xml$/.test(n)).sort();
          const pt = ptNames.length ? await zip.file(ptNames[0]).async('string') : '';
          const errors = await S.checkPivotPackage(zip);
          zipChecks = {
            pageField: (pt.match(/<pageField [^>]*\\/>/) || [''])[0],
            locRef: (pt.match(/location ref="[^"]*"/) || [''])[0],
            hasName: pt.includes('name="PivotTablePV25"'),
            checkErrors: errors,
          };
        }
      }
      const doc = S.docs().find(d => d.name === '透视页字段.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { created: created.created, before, barName, selField, selOptions, selValue, q1Toast, afterQ1, undone, redone, allOk, reSelOk, zipChecks };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"页字段会话表用例异常: {r}")
    elif isinstance(r, dict):
        check(r.get("created") == "PivotTablePV25", f"页字段会话表：创建（{r.get('created')}）")
        b = r.get("before") or {}
        check(b.get("a1") == "季度" and b.get("b1") == "(全部)" and b.get("a2") == "", f"页字段会话表：页行 A1=季度 B1=(全部)、第 2 行空（{b.get('a1')}/{b.get('b1')}/{b.get('a2')}）")
        check(b.get("a3") == "行标签" and b.get("b3") == "求和项:销售额", f"页字段会话表：锚点下移后表头在 A3（{b.get('a3')}/{b.get('b3')}）")
        check(b.get("b6") == "1060", f"页字段会话表：总计 1060（{b.get('b6')}）")
        check(r.get("barName") == "PivotTablePV25", f"页字段会话表：选中页值格工具条浮现（{r.get('barName')}）")
        check(r.get("selField") == "季度", f"页字段会话表：下拉带字段名（{r.get('selField')}）")
        opts = r.get("selOptions") or []
        check("(全部)" in opts and "Q1" in opts and "Q2" in opts, f"页字段会话表：下拉选项 全部/Q1/Q2（{opts}）")
        check(r.get("selValue") == "", f"页字段会话表：当前值 = (全部)（{r.get('selValue')}）")
        tt = str(r.get("q1Toast") or "")
        check("已更新透视表" in tt, f"页字段会话表：改选即应用 toast（{tt[:50]!r}）")
        a = r.get("afterQ1") or {}
        check(a.get("b1") == "Q1" and a.get("b6") == "480" and a.get("b4") == "260" and a.get("b5") == "220", f"页字段会话表：选 Q1 后页行与总计（B1={a.get('b1')} 东区={a.get('b4')} 西区={a.get('b5')} 总计={a.get('b6')}）")
        u = r.get("undone") or {}
        check(u.get("b1") == "(全部)" and u.get("b6") == "1060", f"页字段会话表：撤销一步回 1060 + (全部)（{u.get('b1')}/{u.get('b6')}）")
        rd = r.get("redone") or {}
        check(rd.get("b6") == "480", f"页字段会话表：重做恢复 480（{rd.get('b6')}）")
        check(bool(r.get("allOk")), "页字段会话表：(全部) 往返回 1060")
        check(bool(r.get("reSelOk")), "页字段会话表：再选 Q1 回 480")
        zc = r.get("zipChecks") or {}
        check(zc.get("pageField") == '<pageField fld="2" item="0"/>', f"页字段会话表：解包 pageField@item=0（{zc.get('pageField')}）")
        check(str(zc.get("locRef") or "").startswith('location ref="A3:'), f"页字段会话表：location 从 A3 起（{zc.get('locRef')}）")
        check(bool(zc.get("hasName")) and zc.get("checkErrors") == [], f"页字段会话表：整包自检过（{zc.get('checkErrors')}）")
    else:
        check(False, f"页字段会话表用例异常: {r}")

    # 15.8b2 导入表页字段（PV2-5）：F5-page-selected 单选 Q1 → 选页值格 B1 → 下拉改 Q2（过户改档）
    #   → 静态区按 Q2 重算 → 撤销一步回 Q1 → 保存解包 @item=Q2 下标 + 摘旧接新整包自检；
    #   F6-page-multi 多选编码 → 工具条刷新值不变（夹具静态区=可见项过滤值）、下拉显示 (多项)
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      const loadF = async (path, name) => {
        const fb = await fetch(path);
        if (!fb.ok) return null;
        const snap = await S.xlsxToSnapshot(await fb.arrayBuffer());
        // 保留 __pivotRaw/__pivots（导入表的来源），只换新快照 id（15.7d1 同款防泄漏）
        const { __pivotDefs: _d, __pivotUnitId: _u, __pivotEdited: _e, ...rest } = snap;
        await S.loadSnapshot({ ...rest, id: 'pv2d-' + Date.now() + Math.random().toString(36).slice(2, 6) }, name, null);
        await new Promise(r => setTimeout(r, 900));
        return true;
      };
      const loaded1 = await loadF('/test-assets/pivot/f5/F5-page-selected.xlsx', '导入页字段.xlsx');
      const wb1 = S.api.getActiveWorkbook();
      const ps = wb1.getSheetByName('透视表');
      if (!ps) return { loaded1, error: 'no 透视表 sheet' };
      try { wb1.setActiveSheet(ps); } catch (e) {}
      await new Promise(r => setTimeout(r, 400));
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      const before = { a1: g('A1'), a2: g('A2'), a3: g('A3'), b3: g('B3'), b7: g('B7') };
      // 选中页值格（锚点 A3 → 页值格 B1 = 行 0 列 1）
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const bar = document.querySelector('.pivot-sel-bar');
      const barName = bar?.getAttribute('data-pivot') ?? '';
      const sel = bar?.querySelector('.pivot-page-select') ?? null;
      const selValue = sel?.value ?? '';
      const selOptions = sel ? [...sel.querySelectorAll('option')].map((o) => o.value === '' ? '(全部)' : o.textContent) : [];
      const setSelect = (el, v) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(el, v);
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      let q2Toast = '';
      if (sel) {
        setSelect(sel, 'Q2');
        for (let i = 0; i < 16; i++) {
          await new Promise(r => setTimeout(r, 250));
          const tt = document.querySelector('.toast')?.textContent ?? '';
          if (tt.includes('已更新透视表')) { q2Toast = tt; break; }
        }
      }
      await new Promise(r => setTimeout(r, 500));
      const afterQ2 = { a1: g('A1'), b1: g('B1'), a2: g('A2'), b7: g('B7') };
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const undone = { b7: g('B7') };
      // 重做回 Q2 后保存解包（摘旧接新 + @item=Q2 下标）
      try { await S.api.redo(); } catch (e) { try { S.api.redo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
      let captured = null;
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
      const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
      saveBtn?.click();
      await new Promise(r => setTimeout(r, 600));
      let okBtn = document.querySelector('.modal-mask .modal-actions button.primary') || document.querySelector('.modal-mask .modal-actions button:last-child');
      okBtn?.click();
      for (let i = 0; i < 60 && !captured; i++) await new Promise(r => setTimeout(r, 250));
      URL.createObjectURL = origCreate;
      let zipChecks = null;
      if (captured) {
        const ab = await captured.arrayBuffer();
        for (let i = 0; i < 40 && !(S.JSZip && S.checkPivotPackage); i++) await new Promise(r => setTimeout(r, 250));
        if (S.JSZip && S.checkPivotPackage) {
          const zip = await S.JSZip.loadAsync(ab);
          const ptNames = Object.keys(zip.files).filter(n => /^xl\/pivotTables\/pivotTable\d+\.xml$/.test(n)).sort();
          const pt = ptNames.length ? await zip.file(ptNames[0]).async('string') : '';
          const errors = await S.checkPivotPackage(zip);
          zipChecks = { pageField: (pt.match(/<pageField [^>]*\/>/) || [''])[0], rowFields: (pt.match(/<rowFields[^>]*>[\s\S]*?<\/rowFields>/) || [''])[0], checkErrors: errors };
        }
      }
      const doc1 = S.docs().find(d => d.name === '导入页字段.xlsx');
      if (doc1) {
        const p = S.closeDoc(doc1.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      // F6-page-multi：多选编码可刷新、下拉显示 (多项)
      const loaded2 = await loadF('/test-assets/pivot/f6/F6-page-multi.xlsx', '导入多选页字段.xlsx');
      const wb2 = S.api.getActiveWorkbook();
      const ps2 = wb2.getSheetByName('透视表');
      if (!ps2) return { loaded1, loaded2, error: 'no 透视表 sheet (F6)' };
      try { wb2.setActiveSheet(ps2); } catch (e) {}
      await new Promise(r => setTimeout(r, 400));
      const g2 = (a1) => String(ps2.getRange(a1).getDisplayValue() ?? '');
      const f6before = { a2: g2('A2'), b7: g2('B7') };
      ps2.setActiveRange(ps2.getRange(0, 1, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const f6bar = document.querySelector('.pivot-sel-bar');
      const f6barName = f6bar?.getAttribute('data-pivot') ?? '';
      const f6sel = f6bar?.querySelector('.pivot-page-select') ?? null;
      const f6selValue = f6sel?.selectedOptions?.[0]?.textContent ?? '';
      const f6selDisabled = f6sel?.selectedOptions?.[0]?.disabled ?? false;
      // 工具条刷新（单张）→ 可转换（多选编码）→ 值应保持（夹具静态区已是可见项过滤值）
      const refreshBtn = f6bar ? [...f6bar.querySelectorAll('button')].find(b => b.textContent === '刷新') : null;
      refreshBtn?.click();
      let f6Toast = '';
      for (let i = 0; i < 24; i++) {
        await new Promise(r => setTimeout(r, 250));
        const tt = document.querySelector('.toast')?.textContent ?? '';
        if (tt.includes('已按当前数据刷新')) { f6Toast = tt; break; }
      }
      await new Promise(r => setTimeout(r, 400));
      const f6after = { b7: g2('B7') };
      const doc2 = S.docs().find(d => d.name === '导入多选页字段.xlsx');
      if (doc2) {
        const p = S.closeDoc(doc2.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { loaded1, before, barName, selValue, selOptions, q2Toast, afterQ2, undone, zipChecks, loaded2, f6before, f6barName, f6selValue, f6selDisabled, f6Toast, f6after };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"页字段导入表用例需要先生成 F5/F6 夹具（{r}）")
    elif isinstance(r, dict):
        check(bool(r.get("loaded1")), f"页字段导入表：F5-page-selected 加载（{r.get('loaded1')}）")
        b = r.get("before") or {}
        check(b.get("a1") == "季度" and b.get("a2") == "Q1", f"页字段导入表：夹具页行 A1=季度 A2=Q1（{b.get('a1')}/{b.get('a2')}）")
        check(r.get("barName") == "PivotTable1", f"页字段导入表：选页值格工具条浮现（{r.get('barName')}）")
        check(r.get("selValue") == "Q1", f"页字段导入表：下拉当前值 = Q1（{r.get('selValue')}）")
        opts = r.get("selOptions") or []
        check("(全部)" in opts and "Q1" in opts, f"页字段导入表：下拉选项来自缓存共享项（{opts}）")
        tt = str(r.get("q2Toast") or "")
        check("已更新透视表" in tt, f"页字段导入表：改选 Q2 即过户改档（{tt[:50]!r}）")
        a = r.get("afterQ2") or {}
        check(a.get("b1") == "Q2" and float(a.get("b7") or 0) > 0, f"页字段导入表：页行写 Q2、静态区重算（B1={a.get('b1')} B7={a.get('b7')}）")
        check(str(a.get("a2") or "") == "", f"页字段导入表：旧竖排占位清掉（A2={a.get('a2')}）")
        u = r.get("undone") or {}
        try:
            undoOk = abs(float(u.get("b7")) - float((r.get("before") or {}).get("b7"))) < 1e-6
        except Exception:
            undoOk = False
        check(undoOk, f"页字段导入表：撤销一步回 Q1 的值（{u.get('b7')}）")
        zc = r.get("zipChecks") or {}
        pf = str(zc.get("pageField") or "")
        check('item="1"' in pf, f"页字段导入表：解包 @item=1（Q2 共享项下标）（{pf}）")
        check(str(zc.get("rowFields") or "").startswith('<rowFields count="1">'), f"页字段导入表：行区仍单字段（{zc.get('rowFields')}）")
        check(zc.get("checkErrors") == [], f"页字段导入表：摘旧接新整包自检过（{zc.get('checkErrors')}）")
        check(bool(r.get("loaded2")), f"页字段导入表：F6-page-multi 加载（{r.get('loaded2')}）")
        f6b = r.get("f6before") or {}
        check(f6b.get("a2") == "(多项)", f"页字段导入表：多选页行显示 (多项)（{f6b.get('a2')}）")
        check(r.get("f6barName") == "PivotTable1", f"页字段导入表：多选表工具条浮现（{r.get('f6barName')}）")
        check(r.get("f6selValue") == "(多项)" and bool(r.get("f6selDisabled")), f"页字段导入表：多选下拉显示 (多项) 不可选（{r.get('f6selValue')}）")
        ft = str(r.get("f6Toast") or "")
        check("已按当前数据刷新 1 张" in ft, f"页字段导入表：多选编码可刷新（{ft[:50]!r}）")
        f6a = r.get("f6after") or {}
        check(f6a.get("b7") == f6b.get("b7"), f"页字段导入表：刷新后值与夹具静态区一致（{f6b.get('b7')} → {f6a.get('b7')}）")
    else:
        check(False, f"页字段导入表用例异常: {r}")

    # 15.7d45 值显示方式常用档（透视 v2 PV2-6）：面板值芯片选「总计百分比」→ 预览出百分比、画布不动
    #   → 应用 → 静态区 0.00% 格式显示占比 → 撤销/重做 → 另存解包 dataField showDataAs + numFmtId=10
    #   → 再选「差异」（基准 区域=西区）→ 应用 → 静态区差值 → 解包 baseField/baseItem 真实下标；
    #   导入链路：F5-showdataas（percentOfTotal 支持档）应用内刷新 → 静态区按 0.00% 显示占比
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      const snap0 = await S.getSnapshot();
      const { __pivotDefs: _d0, __pivotUnitId: _u0, __pivots: _p0, __pivotRaw: _r0, __pivotEdited: _e0, ...snap } = snap0;
      await S.loadSnapshot({ ...snap, id: 'pv2d45-' + Date.now() }, '值显示方式.xlsx', null);
      await new Promise(r => setTimeout(r, 600));
      const wb = S.api.getActiveWorkbook();
      const ws = wb.getActiveSheet();
      const srcName = ws.getSheetName();
""" + PV2_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:D12', rows: ['区域'], cols: ['季度'],
        values: [{ field: '销售额', agg: 'sum' }], name: 'PivotTablePV2C',
      });
      await new Promise(r => setTimeout(r, 500));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      const before = { b3: g('B3'), d3: g('D3') };
      // 打开字段面板，值芯片选「总计的百分比」
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const entry = [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板');
      entry?.click();
      await new Promise(r => setTimeout(r, 500));
""" + PV2_PANEL_JS + """
      const sdaSel = document.querySelector('.pivot-field-panel .pivot-sda-select');
      const unsupportedOpt = sdaSel ? [...sdaSel.querySelectorAll('option')].find(o => o.disabled && o.textContent.includes('不支持')) : null;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
      setter.call(sdaSel, 'percentOfTotal');
      sdaSel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 600));
      const previewText = panel?.querySelector('.pivot-live-preview')?.textContent ?? '';
      const previewHasPct = previewText.includes('%');
      const draftCanvas = { b3: g('B3') };
      const applyBtn = await panelBtn('确定');
      const applyOk = !!applyBtn && !applyBtn.disabled;
      applyBtn?.click();
      for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 250));
        if ((document.querySelector('.toast')?.textContent ?? '').includes('已更新透视表')) break;
      }
      await new Promise(r => setTimeout(r, 400));
      const afterPct = { b3: g('B3'), c3: g('C3'), d3: g('D3'), b4: g('B4'), d4: g('D4'), b5: g('B5'), d5: g('D5') };
      // 撤销回原 → 重做恢复百分比
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const undone = { b3: g('B3') };
      try { await S.api.redo(); } catch (e) { try { S.api.redo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const redone = { b3: g('B3') };
      // 另存抓下载 → 解包 dataField
      try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
      let captured = null;
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
      const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
      saveBtn?.click();
      await new Promise(r => setTimeout(r, 600));
      const okBtn = document.querySelector('.modal-mask .modal-actions button.primary') || document.querySelector('.modal-mask .modal-actions button:last-child');
      okBtn?.click();
      for (let i = 0; i < 60 && !captured; i++) await new Promise(r => setTimeout(r, 250));
      URL.createObjectURL = origCreate;
      let pctZip = null;
      if (captured) {
        const ab = await captured.arrayBuffer();
        for (let i = 0; i < 40 && !(S.JSZip && S.checkPivotPackage); i++) await new Promise(r => setTimeout(r, 250));
        if (S.JSZip && S.checkPivotPackage) {
          const zip = await S.JSZip.loadAsync(ab);
          const ptNames = Object.keys(zip.files).filter(n => /^xl\\/pivotTables\\/pivotTable\\d+\\.xml$/.test(n)).sort();
          const pt = ptNames.length ? await zip.file(ptNames[0]).async('string') : '';
          const errors = await S.checkPivotPackage(zip);
          pctZip = { dataField: (pt.match(/<dataField [^>]*>/) || [''])[0], checkErrors: errors };
        }
      }
      // 差异档：撤销回原布局 → 重开面板选「差异…」→ 基准项选西区 → 应用 → 静态区差值
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const entry2 = [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板');
      entry2?.click();
      await new Promise(r => setTimeout(r, 500));
      const sdaSel2 = document.querySelector('.pivot-field-panel .pivot-sda-select');
      setter.call(sdaSel2, 'difference');
      sdaSel2.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 400));
      const baseFieldSel = document.querySelector('.pivot-field-panel .pivot-sda-basefield');
      const baseItemSel = document.querySelector('.pivot-field-panel .pivot-sda-baseitem');
      const baseDefaults = baseFieldSel && baseItemSel ? { field: baseFieldSel.options[baseFieldSel.selectedIndex]?.textContent, item: baseItemSel.value } : null;
      if (baseItemSel) {
        setter.call(baseItemSel, '西区');
        baseItemSel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(r => setTimeout(r, 600));
      }
      const applyBtn2 = [...(document.querySelector('.pivot-field-panel')?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === '确定' && !b.disabled);
      applyBtn2?.click();
      for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 250));
        if ((document.querySelector('.toast')?.textContent ?? '').includes('已更新透视表')) break;
      }
      await new Promise(r => setTimeout(r, 400));
      const afterDiff = { b3: g('B3'), c3: g('C3'), d3: g('D3'), b4: g('B4'), d5: g('D5') };
      URL.createObjectURL = origCreate;
      let captured2 = null;
      const origCreate2 = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { captured2 = b; return 'blob:sheetpi-captured'; };
      const saveBtn2 = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
      saveBtn2?.click();
      await new Promise(r => setTimeout(r, 600));
      const okBtn2 = document.querySelector('.modal-mask .modal-actions button.primary') || document.querySelector('.modal-mask .modal-actions button:last-child');
      okBtn2?.click();
      for (let i = 0; i < 60 && !captured2; i++) await new Promise(r => setTimeout(r, 250));
      URL.createObjectURL = origCreate2;
      let diffZip = null;
      if (captured2) {
        const ab = await captured2.arrayBuffer();
        const zip = await S.JSZip.loadAsync(ab);
        const ptNames = Object.keys(zip.files).filter(n => /^xl\\/pivotTables\\/pivotTable\\d+\\.xml$/.test(n)).sort();
        const pt = ptNames.length ? await zip.file(ptNames[0]).async('string') : '';
        const errors = await S.checkPivotPackage(zip);
        diffZip = { dataField: (pt.match(/<dataField [^>]*>/) || [''])[0], checkErrors: errors };
      }
      const doc = S.docs().find(d => d.name === '值显示方式.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { created: created.created, before, unsupportedOpt: unsupportedOpt?.textContent ?? '', previewHasPct, draftCanvas, applyOk, afterPct, undone, redone, pctZip, baseDefaults, afterDiff, diffZip };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"值显示方式用例异常: {r}")
    elif isinstance(r, dict):
        check(r.get("created") == "PivotTablePV2C", f"值显示方式：会话表创建（{r.get('created')}）")
        b = r.get("before") or {}
        check(b.get("b3") == "260" and b.get("d3") == "610", f"值显示方式：改档前静态区原始值（B3={b.get('b3')} D3={b.get('d3')}）")
        check("不支持" in str(r.get("unsupportedOpt")), f"值显示方式：下拉里不支持档明示禁用项（{r.get('unsupportedOpt')}）")
        check(bool(r.get("previewHasPct")), f"值显示方式：草稿预览出百分比（画布 B3={((r.get('draftCanvas') or {}).get('b3'))}）")
        check(((r.get("draftCanvas") or {}).get("b3")) == "260", "值显示方式：草稿期画布不动")
        check(bool(r.get("applyOk")), "值显示方式：应用按钮可点")
        a = r.get("afterPct") or {}
        check(a.get("b3") == "24.53%" and a.get("c3") == "33.02%" and a.get("d3") == "57.55%", f"值显示方式：静态区总计百分比（B3={a.get('b3')} C3={a.get('c3')} D3={a.get('d3')}）")
        check(a.get("b4") == "20.75%" and a.get("d4") == "42.45%", f"值显示方式：西区行百分比（B4={a.get('b4')} D4={a.get('d4')}）")
        check(a.get("b5") == "45.28%" and a.get("d5") == "100.00%", f"值显示方式：总计行/总计列（B5={a.get('b5')} D5={a.get('d5')}）")
        u = r.get("undone") or {}
        rd = r.get("redone") or {}
        check(u.get("b3") == "260" and rd.get("b3") == "24.53%", f"值显示方式：撤销回 260 / 重做回 24.53%（{u.get('b3')}/{rd.get('b3')}）")
        zc = r.get("pctZip") or {}
        df = str(zc.get("dataField") or "")
        check('showDataAs="percentOfTotal"' in df and 'numFmtId="10"' in df, f"值显示方式：解包 dataField showDataAs + numFmtId=10（{df}）")
        check(zc.get("checkErrors") == [], f"值显示方式：百分比档整包自检过（{zc.get('checkErrors')}）")
        bd = r.get("baseDefaults") or {}
        check(bd.get("field") == "区域" and bd.get("item") == "东区", f"值显示方式：差异档默认基准=第一个行列字段的第一个项（{bd}）")
        ad = r.get("afterDiff") or {}
        check(ad.get("b3") == "40" and ad.get("c3") == "120" and ad.get("d3") == "160", f"值显示方式：差异档东区行 260-220 等（B3={ad.get('b3')} C3={ad.get('c3')} D3={ad.get('d3')}）")
        check(ad.get("b4") == "0" and ad.get("d5") == "", f"值显示方式：基准行自身=0、总计行空白（B4={ad.get('b4')} D5={ad.get('d5')!r}）")
        dz = r.get("diffZip") or {}
        dfd = str(dz.get("dataField") or "")
        check('showDataAs="difference"' in dfd and 'baseField="0"' in dfd and 'baseItem="1"' in dfd and "numFmtId" not in dfd, f"值显示方式：解包差异档 baseField/baseItem 下标、无 numFmtId（{dfd}）")
        check(dz.get("checkErrors") == [], f"值显示方式：差异档整包自检过（{dz.get('checkErrors')}）")
    else:
        check(False, f"值显示方式用例异常: {r}")

    # 15.7d45b 导入链路（PV2-6 放宽判定第 1 条）：F5-showdataas（percentOfTotal 支持档）
    #   应用内刷新 → 静态区按 0.00% 数字格式显示占比（刷新前是夹具裸小数）→ pivot-list 判可刷新
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      let fb;
      try { fb = await fetch('/test-assets/pivot/f5/F5-showdataas.xlsx'); } catch (e) { return { missing: true, err: String(e) }; }
      if (!fb.ok) return { missing: true, status: fb.status };
      const buf = await fb.arrayBuffer();
      const snap = await S.xlsxToSnapshot(buf);
      await S.loadSnapshot(snap, '导入显示方式.xlsx', null);
      await new Promise(r => setTimeout(r, 900));
      const wb = S.api.getActiveWorkbook();
      const hostSheet = wb.getSheetByName('透视表');
      const g = (a1) => String(hostSheet.getRange(a1).getDisplayValue() ?? '');
      const before = { b4: g('B4'), b7: g('B7') };
      const list1 = await S.runTask('pivot-list', {});
      const recalc1 = (list1.pivots ?? []).map((p) => p.recalc?.supported);
      // 加载时的「检测到 N 个数据透视表」toast 固定延迟 1100ms 才弹：若在它之前点「刷新」，
      // 刷新 toast 会在 250ms 轮询采样前被它顶掉（前面 900ms 等待 + 这里 700ms = 点击在 1100ms 之后）
      await new Promise(r => setTimeout(r, 700));
      const noticeBtns = [...(document.querySelector('.pivot-notice')?.querySelectorAll('button') ?? [])].map(b => b.getAttribute('class') || '');
      const refreshBtn = [...(document.querySelector('.pivot-notice')?.querySelectorAll('button') ?? [])]
        .find(b => (b.getAttribute('class') || '').includes('pivot-refresh-btn'));
      refreshBtn?.click();
      let toastText = '';
      const toastsSeen = [];
      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 250));
        const tt = document.querySelector('.toast')?.textContent ?? '';
        if (tt && !toastsSeen.includes(tt)) toastsSeen.push(tt);
        if (tt.includes('已按当前数据刷新')) { toastText = tt; break; }
      }
      await new Promise(r => setTimeout(r, 400));
      const after = { b4: g('B4'), b7: g('B7'), fmtB4: (() => { try { return String(hostSheet.getRange('B4').getNumberFormat?.() ?? ''); } catch (e) { return String(e); } })() };
      const doc = S.docs().find(d => d.name === '导入显示方式.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { before, recalc1, toastText, toastsSeen, noticeBtns, after };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"导入显示方式用例需要先生成 F5 夹具（{r}）")
    elif isinstance(r, dict):
        bef = r.get("before") or {}
        check("%" not in str(bef.get("b4")), f"导入显示方式：刷新前静态区是裸小数（B4={bef.get('b4')}）")
        check(r.get("recalc1") == [True], f"导入显示方式：pivot-list 判可刷新（{r.get('recalc1')}）")
        tt = str(r.get("toastText") or "")
        check("已按当前数据刷新 1 张" in tt, f"导入显示方式：刷新成功（toast={tt[:60]!r}，期间见到：{[t[:24] for t in (r.get('toastsSeen') or [])]}）")
        a = r.get("after") or {}
        check(a.get("b4") == "36.52%" and a.get("b7") == "100.00%", f"导入显示方式：刷新后静态区按 0.00% 显示占比（B4={a.get('b4')} B7={a.get('b7')}）")
        check(a.get("fmtB4") == "0.00%", f"导入显示方式：百分比列数字格式 0.00%（{a.get('fmtB4')}）")
    else:
        check(False, f"导入显示方式用例异常: {r}")

    # 15.7d46 计算字段（透视 v2 PV2-7，蓝本 §7.7）：会话表 → 字段面板「+ 计算字段」
    #   → 公式即时校验（SUM 明示不支持 → 改合法公式）→ 保存 → 字段云出现 fx 芯片
    #   → 芯片菜单只给值区角色 → 点「求和」进值区 → 预览出提成列（草稿画布不动）
    #   → 应用 → 静态区提成列（逐行求值再聚合：61/45/106）→ 撤销/重做 → 保存解包：
    #   cacheField@formula + databaseField="0"、dataField fld=4、pivotFields count=5、整包自检过
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const snap0 = await S.getSnapshot();
      const { __pivotDefs: _d0, __pivotUnitId: _u0, __pivots: _p0, __pivotRaw: _r0, __pivotEdited: _e0, ...snap } = snap0;
      await S.loadSnapshot({ ...snap, id: 'pv2g-' + Date.now() }, '计算字段.xlsx', null);
      await new Promise(r => setTimeout(r, 600));
      const wb = S.api.getActiveWorkbook();
      const ws = wb.getActiveSheet();
      const srcName = ws.getSheetName();
""" + PV2_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:D12', rows: ['区域'], cols: ['季度'],
        values: [{ field: '销售额', agg: 'sum' }], name: 'PivotTablePV2G',
      });
      await new Promise(r => setTimeout(r, 500));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      const before = { a1: g('A1'), d5: g('D5') };
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const entry = [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板');
      entry?.click();
      await new Promise(r => setTimeout(r, 500));
      const panel = document.querySelector('.pivot-field-panel');
      const calcBlock = panel?.querySelector('.pivot-calc-block');
      const calcTitle = calcBlock?.querySelector('.pivot-calc-title')?.textContent ?? '';
      const calcEmpty = calcBlock?.querySelector('.pivot-calc-empty')?.textContent ?? '';
      calcBlock?.querySelector('.pivot-calc-add')?.click();
      await new Promise(r => setTimeout(r, 300));
      const editor = panel?.querySelector('.pivot-calc-editor');
      const setVal = (input, v) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, v);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const nameInput = editor?.querySelector('[data-calc-input="name"]');
      const formulaInput = editor?.querySelector('[data-calc-input="formula"]');
      setVal(nameInput, '提成');
      setVal(formulaInput, 'SUM(销售额)');
      await new Promise(r => setTimeout(r, 300));
      const errBad = editor?.querySelector('.pivot-calc-error')?.textContent ?? '';
      const saveDisabledBad = editor?.querySelector('.pivot-calc-editor-actions button.primary')?.disabled ?? null;
      setVal(formulaInput, '销售额*0.1');
      await new Promise(r => setTimeout(r, 300));
      const errGood = editor?.querySelector('.pivot-calc-error')?.textContent ?? '';
      const saveEnabled = editor ? !editor.querySelector('.pivot-calc-editor-actions button.primary')?.disabled : false;
      editor?.querySelector('.pivot-calc-editor-actions button.primary')?.click();
      await new Promise(r => setTimeout(r, 300));
      const calcRow = panel?.querySelector('[data-calc-row="提成"]');
      const calcRowText = calcRow?.querySelector('.pivot-calc-tag-formula')?.textContent ?? '';
      const calcChip = panel?.querySelector('[data-calc-field="提成"]');
      const chipTitle = calcChip?.getAttribute('title') ?? '';
      let calcMenuButtons = [];
      if (calcChip) {
        calcChip.click();
        await new Promise(r => setTimeout(r, 300));
        const pops = [...document.querySelectorAll('.popover')];
        const pop = pops[pops.length - 1];
        calcMenuButtons = pop ? [...pop.querySelectorAll('button')].map(b => b.textContent) : [];
        const sumBtn = pop ? [...pop.querySelectorAll('button')].find(b => b.textContent === '求和') : null;
        sumBtn?.click();
        await new Promise(r => setTimeout(r, 300));
      }
      const valueZone = [...(panel?.querySelectorAll('.pivot-zone') ?? [])].find(z => z.querySelector('.pivot-zone-label')?.textContent === '值');
      const valueChips = [...(valueZone?.querySelectorAll('.assign-tag') ?? [])].map(c => (c.childNodes[0]?.textContent ?? ''));
      const previewText = panel?.querySelector('.pivot-live-preview')?.textContent ?? '';
      const draftCanvas = { a1: g('A1'), d5: g('D5') };
      const applyBtn = [...(panel?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === '确定');
      const applyOk = !!applyBtn && !applyBtn.disabled;
      applyBtn?.click();
      let appliedToast = '';
      for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 250));
        const tt = document.querySelector('.toast')?.textContent ?? '';
        if (tt.includes('已更新透视表')) { appliedToast = tt; break; }
      }
      await new Promise(r => setTimeout(r, 400));
      const panelClosed = !document.querySelector('.pivot-field-panel');
      const after = { a4: g('A4'), b4: g('B4'), c4: g('C4'), g4: g('G4'), g6: g('G6'), a1: g('A1') };
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const undone = { c4: g('C4'), g6: g('G6') };
      try { await S.api.redo(); } catch (e) { try { S.api.redo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const redone = { c4: g('C4'), g4: g('G4') };
      try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
      let captured = null;
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
      const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
      saveBtn?.click();
      await new Promise(r => setTimeout(r, 600));
      const okBtn = document.querySelector('.modal-mask .modal-actions button.primary') || document.querySelector('.modal-mask .modal-actions button:last-child');
      okBtn?.click();
      for (let i = 0; i < 60 && !captured; i++) await new Promise(r => setTimeout(r, 250));
      URL.createObjectURL = origCreate;
      let bytesLen = 0, zipChecks = null;
      if (captured) {
        const ab = await captured.arrayBuffer();
        bytesLen = ab.byteLength;
        for (let i = 0; i < 40 && !(S.JSZip && S.checkPivotPackage); i++) await new Promise(r => setTimeout(r, 250));
        if (S.JSZip && S.checkPivotPackage) {
          const zip = await S.JSZip.loadAsync(ab);
          const ptNames = Object.keys(zip.files).filter(n => /^xl\\/pivotTables\\/pivotTable\\d+\\.xml$/i.test(n)).sort();
          const pt = ptNames.length ? await zip.file(ptNames[0]).async('string') : '';
          const cdNames = Object.keys(zip.files).filter(n => /^xl\\/pivotCache\\/pivotCacheDefinition\\d+\\.xml$/i.test(n));
          const cd = cdNames.length ? await zip.file(cdNames[0]).async('string') : '';
          const errors = await S.checkPivotPackage(zip);
          zipChecks = {
            cacheFields5: cd.includes('<cacheFields count="5">'),
            calcCacheField: cd.includes('formula="销售额*0.1"') && cd.includes('databaseField="0"'),
            sourceCacheFields: cd.includes('name="销售额"') && cd.includes('name="区域"'),
            pivotFields5: pt.includes('<pivotFields count="5">'),
            dataFields: (pt.match(/<dataFields[^>]*>[\\s\\S]*?<\\/dataFields>/) || [''])[0],
            checkErrors: errors,
          };
        }
      }
      const doc = S.docs().find(d => d.name === '计算字段.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { created: created.created, before, calcTitle, calcEmpty, errBad, saveDisabledBad, errGood, saveEnabled,
               calcRowText, chipTitle, calcMenuButtons, valueChips, previewHasBonus: previewText.includes('提成'),
               previewHas26: previewText.includes('26'), draftCanvas, applyOk, appliedToast, panelClosed,
               after, undone, redone, bytesLen, zipChecks };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"计算字段用例异常: {r}")
    elif isinstance(r, dict):
        check(r.get("created") == "PivotTablePV2G", f"计算字段：会话表创建（{r.get('created')}）")
        b = r.get("before") or {}
        check(b.get("a1") == "求和项:销售额" and b.get("d5") == "1060", f"计算字段：改档前静态区（{b}）")
        cb = r.get("calcTitle")
        check(cb == "计算字段" and bool(r.get("calcEmpty")), f"计算字段：面板有「计算字段」块与空态提示（{cb}）")
        eb = str(r.get("errBad") or "")
        check("SUM" in eb and "不支持" in eb, f"计算字段：SUM 公式即时校验明示不支持（{eb[:60]!r}）")
        check(r.get("saveDisabledBad") is True, f"计算字段：非法公式时保存按钮置灰（disabled={r.get('saveDisabledBad')}）")
        check((r.get("errGood") or "") == "" and bool(r.get("saveEnabled")), f"计算字段：合法公式无错误、保存可点（{r.get('errGood')}）")
        cr = str(r.get("calcRowText") or "")
        check(cr == "销售额*0.1", f"计算字段：保存后清单带公式（{cr!r}）")
        check("销售额*0.1" in str(r.get("chipTitle") or ""), f"计算字段：字段云 fx 芯片带公式提示（{r.get('chipTitle')}）")
        mb = r.get("calcMenuButtons") or []
        check("求和" in mb and "计数" in mb and "筛选" not in mb and "行字段" not in mb and "列字段" not in mb,
              f"计算字段：芯片菜单只有值区角色（{mb}）")
        vc = r.get("valueChips") or []
        check("销售额" in vc and "提成" in vc, f"计算字段：点「求和」后值区两条芯片（{vc}）")
        check(bool(r.get("previewHasBonus")) and bool(r.get("previewHas26")), "计算字段：预览含提成列与 26（东区 Q1 = 260×0.1）")
        d = r.get("draftCanvas") or {}
        check(d.get("a1") == "求和项:销售额" and d.get("d5") == "1060", f"计算字段：草稿期画布不动（{d}）")
        check(bool(r.get("applyOk")), "计算字段：应用按钮可点")
        tt = str(r.get("appliedToast") or "")
        check("已更新透视表" in tt, f"计算字段：应用后 toast（{tt[:60]!r}）")
        check(bool(r.get("panelClosed")), "计算字段：应用成功后面板关闭")
        a = r.get("after") or {}
        check(a.get("a1") == "求和项:销售额" and a.get("a4") == "东区" and a.get("b4") == "260", f"计算字段：静态区源字段列不变（B4={a.get('b4')}）")
        check(a.get("c4") == "26" and a.get("g4") == "61" and a.get("g6") == "106",
              f"计算字段：提成列按逐行求值再聚合（C4={a.get('c4')} G4={a.get('g4')} G6={a.get('g6')}）")
        u = r.get("undone") or {}
        check(u.get("c4") == "230" and (u.get("g6") or "") == "", f"计算字段：撤销一步回单值布局（C4={u.get('c4')}，西区 Q2=230）")
        rd = r.get("redone") or {}
        check(rd.get("c4") == "26" and rd.get("g4") == "61", f"计算字段：重做恢复提成列（C4={rd.get('c4')} G4={rd.get('g4')}）")
        check(bool(r.get("bytesLen")), f"计算字段：保存触发下载（{r.get('bytesLen')} 字节）")
        zc = r.get("zipChecks") or {}
        check(zc.get("cacheFields5") is True and zc.get("sourceCacheFields") is True, f"计算字段：cacheFields count=5（源 4 + 计算 1）（{str(zc.get('cacheFields5'))}/{str(zc.get('sourceCacheFields'))}）")
        check(zc.get("calcCacheField") is True, f"计算字段：cacheField@formula + databaseField=\"0\"（{str(zc.get('calcCacheField'))}）")
        check(zc.get("pivotFields5") is True, f"计算字段：pivotFields count=5（{str(zc.get('pivotFields5'))}）")
        df = str(zc.get("dataFields") or "")
        check('fld="4"' in df and "求和项:提成" in df, f"计算字段：dataField@fld=4 指向计算字段（{df}）")
        check(zc.get("checkErrors") == [], f"计算字段：整包自检过（{zc.get('checkErrors')}）")
    else:
        check(False, f"计算字段用例异常: {r}")

    # 15.7d46b 计算字段导入链（PV2-7）：F5-calc 导入 → pivot-list 判可刷新 → 改源 → 提示条刷新
    #   → 提成列按新源重算（逐行求值再聚合）→ 面板可打开（计算字段回填草稿）；
    #   F5-calc-bad（SUM 公式）→ 刷新给逐条原因、静态区原样、pivot-list recalc=false
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      let fb;
      try { fb = await fetch('/test-assets/pivot/f5/F5-calc.xlsx'); } catch (e) { return { missing: true, err: String(e) }; }
      if (!fb.ok) return { missing: true, status: fb.status };
      const buf = await fb.arrayBuffer();
      const snap = await S.xlsxToSnapshot(buf);
      await S.loadSnapshot(snap, '导入计算字段.xlsx', null);
      await new Promise(r => setTimeout(r, 1400));
      const wb = S.api.getActiveWorkbook();
      wb.setActiveSheet?.(wb.getSheetByName('透视表'));
      await new Promise(r => setTimeout(r, 400));
      const ps = wb.getActiveSheet();
      const num = (a1) => { const x = ps.getRange(a1).getValue(); const n = typeof x === 'number' ? x : Number(String(x ?? '').replace(/[, ]/g, '')); return Number.isFinite(n) ? n : null; };
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      const before = { a3: g('A3'), b3: g('B3'), a4: g('A4'), b4: num('B4'), b5: num('B5'), b6: num('B6'), b7: num('B7') };
      const list1 = await S.runTask('pivot-list', {});
      const recalc1 = (list1.pivots ?? []).map((p) => p.recalc?.supported);
      // 改源一格：订单明细 D2（源区域 A1:D121 的销售额首行 100 → 200）→ 东区 610→710
      const ws = wb.getSheetByName('订单明细');
      const d2raw = Number(ws.getRange('D2').getValue() ?? 0);
      ws.getRange(1, 3, 1, 1).setValue(d2raw + 100);
      await new Promise(r => setTimeout(r, 300));
      const refreshBtn = [...(document.querySelector('.pivot-notice')?.querySelectorAll('button') ?? [])]
        .find(b => (b.getAttribute('class') || '').includes('pivot-refresh-btn'));
      refreshBtn?.click();
      let toastText = '';
      for (let i = 0; i < 16; i++) {
        await new Promise(r => setTimeout(r, 250));
        const tt = document.querySelector('.toast')?.textContent ?? '';
        if (tt.includes('已按当前数据刷新')) { toastText = tt; break; }
      }
      await new Promise(r => setTimeout(r, 400));
      const afterRefresh = { b4: num('B4'), b7: num('B7'), a4: g('A4') };
      // 面板：选区命中 → 工具条 → 字段面板（判定表全过才放行；计算字段回填草稿）
      ps.setActiveRange(ps.getRange(2, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      const entry = [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板');
      entry?.click();
      await new Promise(r => setTimeout(r, 500));
      const panel = document.querySelector('.pivot-field-panel');
      const panelName = panel?.getAttribute('data-pivot') ?? '';
      const calcRow = panel?.querySelector('[data-calc-row="提成"]');
      const calcRowFormula = calcRow?.querySelector('.pivot-calc-tag-formula')?.textContent ?? '';
      const calcChip = panel?.querySelector('[data-calc-field="提成"]');
      const valueZone = [...(panel?.querySelectorAll('.pivot-zone') ?? [])].find(z => z.querySelector('.pivot-zone-label')?.textContent === '值');
      const valueChips = [...(valueZone?.querySelectorAll('.assign-tag') ?? [])].map(c => (c.childNodes[0]?.textContent ?? ''));
      const cancelBtn = [...(panel?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === '取消');
      cancelBtn?.click();
      await new Promise(r => setTimeout(r, 300));
      const panelClosed = !document.querySelector('.pivot-field-panel');
      const doc = S.docs().find(d => d.name === '导入计算字段.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      // ---- F5-calc-bad：白名单外公式（SUM）→ 刷新逐条原因、静态区原样、recalc=false
      let fb2;
      try { fb2 = await fetch('/test-assets/pivot/f5/F5-calc-bad.xlsx'); } catch (e) { return { missing: true, err: String(e) }; }
      if (!fb2.ok) return { missing: true, status: fb2.status };
      const snapB = await S.xlsxToSnapshot(await fb2.arrayBuffer());
      await S.loadSnapshot(snapB, '导入计算字段非法.xlsx', null);
      await new Promise(r => setTimeout(r, 1400));
      const wb2 = S.api.getActiveWorkbook();
      wb2.setActiveSheet?.(wb2.getSheetByName('透视表'));
      await new Promise(r => setTimeout(r, 400));
      const ps2 = wb2.getActiveSheet();
      const g2 = (a1) => String(ps2.getRange(a1).getDisplayValue() ?? '');
      const badBefore = { a4: g2('A4'), b4: g2('B4'), b6: g2('B6') };
      const list2 = await S.runTask('pivot-list', {});
      const recalc2 = (list2.pivots ?? []).map((p) => `${p.recalc?.supported}:${(p.recalc?.reasons ?? []).map((x) => x.kind).join(',')}`);
      const refreshBtn2 = [...(document.querySelector('.pivot-notice')?.querySelectorAll('button') ?? [])]
        .find(b => (b.getAttribute('class') || '').includes('pivot-refresh-btn'));
      refreshBtn2?.click();
      let badToast = '';
      for (let i = 0; i < 16; i++) {
        await new Promise(r => setTimeout(r, 250));
        const tt = document.querySelector('.toast')?.textContent ?? '';
        if (tt.includes('计算字段') || tt.includes('不支持')) { badToast = tt; break; }
      }
      await new Promise(r => setTimeout(r, 300));
      const badAfter = { a4: g2('A4'), b4: g2('B4'), b6: g2('B6') };
      const doc2 = S.docs().find(d => d.name === '导入计算字段非法.xlsx');
      if (doc2) {
        const p = S.closeDoc(doc2.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { before, recalc1, d2raw, afterRefresh, toastText, panelName, calcRowFormula, hasCalcChip: !!calcChip,
               valueChips, panelClosed, badBefore, recalc2, badToast, badAfter };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"计算字段导入链用例需要先生成 F5 夹具 public/test-assets/pivot/f5/F5-calc.xlsx（{r}）")
    elif isinstance(r, dict):
        b = r.get("before") or {}
        regionSum = (b.get("b4") or 0) + (b.get("b5") or 0) + (b.get("b6") or 0)
        check(b.get("a3") == "行标签" and b.get("b3") == "求和项:提成" and isinstance(b.get("b4"), float) and isinstance(b.get("b7"), float) and abs(regionSum - (b.get("b7") or 0)) < 1e-6,
              f"计算字段导入链：夹具静态区提成列，三区合计=总计（B4={b.get('b4')} B5={b.get('b5')} B6={b.get('b6')} B7={b.get('b7')}）")
        check(all(x is True for x in (r.get("recalc1") or [])) and len(r.get("recalc1") or []) == 1,
              f"计算字段导入链：pivot-list recalc 可刷新（白名单内放宽）: {r.get('recalc1')}")
        a = r.get("afterRefresh") or {}
        expBonus = None
        try:
            expBonus = round((b.get("b4") or 0) + 10, 6)
        except Exception:
            expBonus = None
        check(a.get("b4") == expBonus, f"计算字段导入链：改源后刷新提成列按新源重算（B4={a.get('b4')}，期望 {expBonus}）")
        check(a.get("b7") == (b.get("b7") or 0) + 10, f"计算字段导入链：总计列同步 +10（B7={a.get('b7')}）")
        tt = str(r.get("toastText") or "")
        check("已按当前数据刷新 1 张透视表" in tt, f"计算字段导入链：刷新 toast（{tt[:60]!r}）")
        check(r.get("panelName") == "PivotTable1", f"计算字段导入链：面板过判定表打开（{r.get('panelName')}）")
        check((r.get("calcRowFormula") or "") == "销售额*0.1", f"计算字段导入链：计算字段回填草稿（{r.get('calcRowFormula')!r}）")
        check(bool(r.get("hasCalcChip")), "计算字段导入链：字段云有 fx 芯片")
        vc = r.get("valueChips") or []
        check("提成" in vc, f"计算字段导入链：值区芯片回填（{vc}）")
        check(bool(r.get("panelClosed")), "计算字段导入链：取消关面板")
        rc2 = r.get("recalc2") or []
        check(len(rc2) == 1 and rc2[0].startswith("false:") and "calculatedField" in rc2[0],
              f"计算字段导入链：白名单外 recalc=false + calculatedField（{rc2}）")
        bt = str(r.get("badToast") or "")
        check("计算字段" in bt and "SUM" in bt, f"计算字段导入链：刷新 toast 明示 SUM 不支持（{bt[:80]!r}）")
        bb = r.get("badBefore") or {}
        ba = r.get("badAfter") or {}
        check(bb == ba and (bb.get("b4") or "") != "", f"计算字段导入链：白名单外静态区原样（{bb.get('b4')} → {ba.get('b4')}）")
    else:
        check(False, f"计算字段导入链用例异常: {r}")

    # 15.8c1 数值分组（PV2-8b）：会话表（行=销售额、计数）→ 面板菜单「数值分组…」填 0/50/200 → 应用
    #   → 静态区按桶（0-50/50-100/100-150/150-200 计数 2/5/3/1、总计 11）→ 撤销回 11 叶行 → 重做
    #   → 保存抓下载 → 解包：追加 cacheField 销售额2（fieldGroup par=4 base=3 + rangePr + groupItems <s>）、
    #   pivotFields count=5、rowFields x=4、items=桶数+default、整包自检过 → 清除分组应用回叶行
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      const snap0 = await S.getSnapshot();
      const { __pivotDefs: _d0, __pivotUnitId: _u0, __pivots: _p0, __pivotRaw: _r0, __pivotEdited: _e0, ...snap } = snap0;
      await S.loadSnapshot({ ...snap, id: 'pv2c1-' + Date.now() }, '透视分组.xlsx', null);
      await new Promise(r => setTimeout(r, 600));
      const wb = S.api.getActiveWorkbook();
      const ws = wb.getActiveSheet();
      const srcName = ws.getSheetName();
""" + PV2_DATA_JS + """
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:D12', rows: ['销售额'], cols: [],
        values: [{ field: '销售额', agg: 'count' }], name: 'PivotTablePV2C1',
      });
      await new Promise(r => setTimeout(r, 500));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      const before = { a1: g('A1'), a2: g('A2'), a12: g('A12'), a13: g('A13') };
      // 打开字段面板 → 销售额（chips[3]）菜单 → 数值分组…
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板')?.click();
      await new Promise(r => setTimeout(r, 500));
      const panel = document.querySelector('.pivot-field-panel');
      const chips = [...(panel?.querySelectorAll('.field-chip-btn') ?? [])];
      chips[3]?.click();
      await new Promise(r => setTimeout(r, 300));
      let pop = [...document.querySelectorAll('.popover')].pop();
      const openBtn = pop?.querySelector('[data-testid="pivot-group-numeric-open"]');
      openBtn?.click();
      await new Promise(r => setTimeout(r, 300));
      // 参数 0 / 50 / 200（React 受控输入走原生 setter + input 事件）
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const setNum = (testid, val) => {
        const input = [...document.querySelectorAll('.popover input[data-testid]')].find((i) => i.getAttribute('data-testid') === testid);
        if (!input) return false;
        setter.call(input, String(val)); input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      };
      const okSet = [setNum('pivot-group-start', 0), setNum('pivot-group-step', 50), setNum('pivot-group-end', 200)];
      await new Promise(r => setTimeout(r, 300));
      pop = [...document.querySelectorAll('.popover')].pop();
      pop?.querySelector('[data-testid="pivot-group-apply"]')?.click();
      await new Promise(r => setTimeout(r, 400));
      const previewText = panel?.querySelector('.pivot-live-preview')?.textContent ?? '';
      const previewOk = previewText.includes('0-50') && previewText.includes('150-200') && !previewText.includes('东区');
      // 应用 → 静态区按桶
      [...(panel?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === '确定')?.click();
      let applied = false;
      for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 250));
        if ((document.querySelector('.toast')?.textContent ?? '').includes('已更新透视表')) { applied = true; break; }
      }
      await new Promise(r => setTimeout(r, 400));
      const after = { a1: g('A1'), b1: g('B1'), a2: g('A2'), b2: g('B2'), a3: g('A3'), b3: g('B3'),
                      a4: g('A4'), b4: g('B4'), a5: g('A5'), b5: g('B5'), a6: g('A6'), b6: g('B6') };
      // 撤销回 11 叶行 → 重做回桶
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const undone = { a2: g('A2'), a13: g('A13') };
      try { await S.api.redo(); } catch (e) { try { S.api.redo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const redone = { a2: g('A2') };
      // 清除分组（保存前：保存后会话 def 清空、工具条不再浮现）→ 应用 → 回叶行
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板')?.click();
      await new Promise(r => setTimeout(r, 500));
      const panel2 = document.querySelector('.pivot-field-panel');
      const chips2 = [...(panel2?.querySelectorAll('.field-chip-btn') ?? [])];
      chips2[3]?.click();
      await new Promise(r => setTimeout(r, 300));
      const pop2 = [...document.querySelectorAll('.popover')].pop();
      const summary = pop2?.querySelector('.pivot-group-summary')?.textContent ?? '';
      pop2?.querySelector('[data-testid="pivot-group-clear"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      [...(panel2?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === '确定')?.click();
      let cleared = false;
      for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 250));
        if ((document.querySelector('.toast')?.textContent ?? '').includes('已更新透视表')) { cleared = true; break; }
      }
      await new Promise(r => setTimeout(r, 400));
      const afterClear = { a2: g('A2'), a13: g('A13'), b13: g('B13') };
      // 重新应用分组（0/50/200）→ 桶布局 → 保存对账带分组的部件
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板')?.click();
      await new Promise(r => setTimeout(r, 500));
      const panel3 = document.querySelector('.pivot-field-panel');
      const chips3 = [...(panel3?.querySelectorAll('.field-chip-btn') ?? [])];
      chips3[3]?.click();
      await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.popover')].pop()?.querySelector('[data-testid="pivot-group-numeric-open"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      const setNum2 = (testid, val) => {
        const input = [...document.querySelectorAll('.popover input[data-testid]')].find((i) => i.getAttribute('data-testid') === testid);
        if (!input) return false;
        setter.call(input, String(val)); input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      };
      const reApplied = [setNum2('pivot-group-start', 0), setNum2('pivot-group-step', 50), setNum2('pivot-group-end', 200)];
      await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.popover')].pop()?.querySelector('[data-testid="pivot-group-apply"]')?.click();
      await new Promise(r => setTimeout(r, 400));
      [...(panel3?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === '确定')?.click();
      let reappliedToast = false;
      for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 250));
        if ((document.querySelector('.toast')?.textContent ?? '').includes('已更新透视表')) { reappliedToast = true; break; }
      }
      await new Promise(r => setTimeout(r, 400));
      const afterReapply = { a2: g('A2'), b2: g('B2'), a6: g('A6') };
      // 保存抓下载 → 解包对账
      try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
      let captured = null;
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
      const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
      saveBtn?.click();
      await new Promise(r => setTimeout(r, 600));
      const okBtn = document.querySelector('.modal-mask .modal-actions button.primary') || document.querySelector('.modal-mask .modal-actions button:last-child');
      okBtn?.click();
      for (let i = 0; i < 60 && !captured; i++) await new Promise(r => setTimeout(r, 250));
      URL.createObjectURL = origCreate;
      let bytesLen = 0, zipChecks = null;
      if (captured) {
        const ab = await captured.arrayBuffer();
        bytesLen = ab.byteLength;
        for (let i = 0; i < 40 && !(S.JSZip && S.checkPivotPackage); i++) await new Promise(r => setTimeout(r, 250));
        if (S.JSZip && S.checkPivotPackage) {
          const zip = await S.JSZip.loadAsync(ab);
          const cdNames = Object.keys(zip.files).filter(n => /^xl\\/pivotCache\\/pivotCacheDefinition\\d+\\.xml$/.test(n));
          const cd = cdNames.length ? await zip.file(cdNames[0]).async('string') : '';
          const ptNames = Object.keys(zip.files).filter(n => /^xl\\/pivotTables\\/pivotTable\\d+\\.xml$/.test(n));
          const pt = ptNames.length ? await zip.file(ptNames[0]).async('string') : '';
          const errors = await S.checkPivotPackage(zip);
          zipChecks = {
            cdFields: (cd.match(/<cacheFields count="\\d+">/) || [''])[0],
            groupedField: cd.includes('name="销售额2"'),
            fieldGroupAttrs: (cd.match(/<fieldGroup par="\\d+" base="\\d+">/) || [''])[0],
            rangePr: (cd.match(/<rangePr [^>]*groupBy="range"[^>]*\\/>/) || [''])[0],
            groupItems: (cd.match(/<groupItems count="\\d+">[\\s\\S]*?<\\/groupItems>/) || [''])[0],
            ptPivotFields: (pt.match(/<pivotFields count="\\d+">/) || [''])[0],
            ptBaseField: pt.includes('<pivotField dataField="1" showAll="0"/>'),
            ptRowFields: (pt.match(/<rowFields[^>]*>[\\s\\S]*?<\\/rowFields>/) || [''])[0],
            ptItems: (pt.match(/<pivotField axis="axisRow" showAll="0"><items count="\\d+">/) || [''])[0],
            locRef: (pt.match(/location ref="[^"]*"/) || [''])[0],
            checkErrors: errors,
          };
        }
      }
      const doc = S.docs().find(d => d.name === '透视分组.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { created: created.created, before, okSet, previewOk, applied, after, undone, redone,
               summary, cleared, afterClear, reApplied, reappliedToast, afterReapply,
               bytesLen, zipChecks };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"数值分组用例异常: {r}")
    elif isinstance(r, dict):
        check(r.get("created") == "PivotTablePV2C1", f"数值分组：会话表创建（{r.get('created')}）")
        b = r.get("before") or {}
        check(b.get("a1") == "行标签" and b.get("a2") == "30" and b.get("a12") == "200" and b.get("a13") == "总计", f"数值分组：改档前 11 叶行（A2={b.get('a2')} A13={b.get('a13')}）")
        okSet = r.get("okSet") or []
        check(all(okSet), f"数值分组：参数输入 0/50/200 注入（{okSet}）")
        check(bool(r.get("previewOk")), "数值分组：草稿预览按桶（0-50…150-200，无东区）")
        check(bool(r.get("applied")), "数值分组：应用成功 toast")
        a = r.get("after") or {}
        check(a.get("a1") == "行标签" and a.get("b1") == "计数项:销售额", f"数值分组：桶表头（{a.get('a1')} | {a.get('b1')}）")
        check(a.get("a2") == "0-50" and a.get("b2") == "1", f"数值分组：首桶 0-50 计 1（30；50 归下桶：{a.get('a2')}·{a.get('b2')}）")
        check(a.get("a3") == "50-100" and a.get("b3") == "5", f"数值分组：50-100 计 5（{a.get('b3')}）")
        check(a.get("a4") == "100-150" and a.get("b4") == "3", f"数值分组：100-150 计 3（{a.get('b4')}）")
        check(a.get("a5") == "150-200" and a.get("b5") == "2", f"数值分组：末桶 150-200 计 2（150 归本桶+200：{a.get('b5')}）")
        check(a.get("a6") == "总计" and a.get("b6") == "11", f"数值分组：总计 11（{a.get('a6')}·{a.get('b6')}）")
        u = r.get("undone") or {}
        check(u.get("a2") == "30" and u.get("a13") == "总计", f"数值分组：撤销一步回叶行（A2={u.get('a2')}）")
        rd = r.get("redone") or {}
        check(rd.get("a2") == "0-50", f"数值分组：重做恢复桶（{rd.get('a2')}）")
        zc = r.get("zipChecks") or {}
        check(bool(r.get("bytesLen")), f"数值分组：保存触发下载（{r.get('bytesLen')} 字节）")
        check(zc.get("cdFields") == '<cacheFields count="5">', f"数值分组：cacheFields count=4+1（{zc.get('cdFields')}）")
        check(bool(zc.get("groupedField")), "数值分组：追加 cacheField 销售额2")
        check(zc.get("fieldGroupAttrs") == '<fieldGroup par="4" base="3">', f"数值分组：fieldGroup par=4 base=3（{zc.get('fieldGroupAttrs')}）")
        check(zc.get("rangePr") == '<rangePr autoStart="1" autoEnd="1" groupBy="range" startNum="0" endNum="200" groupInterval="50"/>', f"数值分组：rangePr 逐属性（{zc.get('rangePr')}）")
        check(zc.get("groupItems") == '<groupItems count="4"><s v="0-50"/><s v="50-100"/><s v="100-150"/><s v="150-200"/></groupItems>', f"数值分组：groupItems <s> 逐桶（{zc.get('groupItems')}）")
        check(zc.get("ptPivotFields") == '<pivotFields count="5">', f"数值分组：pivotFields count=4+1（{zc.get('ptPivotFields')}）")
        check(bool(zc.get("ptBaseField")), "数值分组：基字段退轴保留 dataField")
        check(zc.get("ptRowFields") == '<rowFields count="1"><field x="4"/></rowFields>', f"数值分组：rowFields 指追加字段（{zc.get('ptRowFields')}）")
        check(zc.get("ptItems") == '<pivotField axis="axisRow" showAll="0"><items count="5">', f"数值分组：items=桶数+default（{zc.get('ptItems')}）")
        check(zc.get("locRef") == 'location ref="A1:B6"', f"数值分组：location 按桶数（{zc.get('locRef')}）")
        check(zc.get("checkErrors") == [], f"数值分组：checkPivotPackage 过（{zc.get('checkErrors')}）")
        check("数值分组" in str(r.get("summary")) and "0" in str(r.get("summary")), f"数值分组：菜单显示已分组摘要（{r.get('summary')}）")
        check(bool(r.get("cleared")), "数值分组：清除分组应用成功")
        ac = r.get("afterClear") or {}
        check(ac.get("a2") == "30" and ac.get("a13") == "总计" and ac.get("b13") == "11", f"数值分组：清除后回 11 叶行（A2={ac.get('a2')} 总计={ac.get('b13')}）")
        check(all(r.get("reApplied") or []), f"数值分组：重新应用分组参数注入（{r.get('reApplied')}）")
        check(bool(r.get("reappliedToast")), "数值分组：重新应用成功")
        ar = r.get("afterReapply") or {}
        check(ar.get("a2") == "0-50" and ar.get("a6") == "总计", f"数值分组：重新应用回桶布局（A2={ar.get('a2')}）")
    else:
        check(False, f"数值分组用例异常: {r}")

    # 15.8c2 日期分组（PV2-8c）：日期列（序列数 + yyyy-mm-dd 格式）建表 → 面板菜单「按月」→ 应用
    #   → 静态区按月桶（2026-01..04 求和 300/300/900/600、总计 2100）→ 保存抓下载 → 解包：
    #   fieldGroup par=2 base=0 + rangePr groupBy=months/startDate/endDate + groupItems <d> 逐桶首日、整包自检过
    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      const snap0 = await S.getSnapshot();
      const { __pivotDefs: _d0, __pivotUnitId: _u0, __pivots: _p0, __pivotRaw: _r0, __pivotEdited: _e0, ...snap } = snap0;
      await S.loadSnapshot({ ...snap, id: 'pv2c2-' + Date.now() }, '透视日期分组.xlsx', null);
      await new Promise(r => setTimeout(r, 600));
      const wb = S.api.getActiveWorkbook();
      const ws = wb.getActiveSheet();
      const srcName = ws.getSheetName();
      const serial = (y, m, d) => Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
      const rows = [
        ['日期', '数量'],
        [serial(2026, 1, 5), 100], [serial(2026, 1, 20), 200], [serial(2026, 2, 11), 300],
        [serial(2026, 3, 2), 400], [serial(2026, 3, 31), 500], [serial(2026, 4, 18), 600],
      ];
      ws.getRange(0, 0, rows.length, 2).setValues(rows);
      ws.getRange(1, 0, rows.length - 1, 1).setNumberFormat('yyyy-mm-dd');
      await new Promise(r => setTimeout(r, 500));
      const created = await S.runTask('pivot-create', {
        sheet: srcName, range: 'A1:B7', rows: ['日期'], cols: [],
        values: [{ field: '数量', agg: 'sum' }], name: 'PivotTablePV2C2',
      });
      await new Promise(r => setTimeout(r, 500));
      const ps = S.api.getActiveWorkbook().getActiveSheet();
      const g = (a1) => String(ps.getRange(a1).getDisplayValue() ?? '');
      const before = { a1: g('A1'), a2: g('A2') };
      // 打开字段面板 → 日期（chips[0]）菜单 → 按月
      ps.setActiveRange(ps.getRange(0, 0, 1, 1));
      await new Promise(r => setTimeout(r, 1300));
      [...(document.querySelector('.pivot-sel-bar')?.querySelectorAll('button') ?? [])].find(b => b.textContent === '字段面板')?.click();
      await new Promise(r => setTimeout(r, 500));
      const panel = document.querySelector('.pivot-field-panel');
      const chips = [...(panel?.querySelectorAll('.field-chip-btn') ?? [])];
      chips[0]?.click();
      await new Promise(r => setTimeout(r, 300));
      const pop = [...document.querySelectorAll('.popover')].pop();
      const byMonth = pop?.querySelector('[data-testid="pivot-group-months"]');
      const byQuarter = !!pop?.querySelector('[data-testid="pivot-group-quarters"]');
      const byYear = !!pop?.querySelector('[data-testid="pivot-group-years"]');
      byMonth?.click();
      await new Promise(r => setTimeout(r, 400));
      const previewText = panel?.querySelector('.pivot-live-preview')?.textContent ?? '';
      const previewOk = previewText.includes('2026-03') && !previewText.includes('2026-03-02');
      [...(panel?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === '确定')?.click();
      let applied = false;
      for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 250));
        if ((document.querySelector('.toast')?.textContent ?? '').includes('已更新透视表')) { applied = true; break; }
      }
      await new Promise(r => setTimeout(r, 400));
      const after = { a1: g('A1'), b1: g('B1'), a2: g('A2'), b2: g('B2'), a3: g('A3'), b3: g('B3'),
                      a4: g('A4'), b4: g('B4'), a5: g('A5'), b5: g('B5'), a6: g('A6'), b6: g('B6') };
      // 撤销回日期叶行 → 重做
      try { await S.api.undo(); } catch (e) { try { S.api.undo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      const undone = { a2: g('A2') };
      try { await S.api.redo(); } catch (e) { try { S.api.redo(); } catch (e2) {} }
      await new Promise(r => setTimeout(r, 600));
      // 保存抓下载 → 解包
      try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
      let captured = null;
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
      const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => (b.getAttribute('title') || '').startsWith('保存'));
      saveBtn?.click();
      await new Promise(r => setTimeout(r, 600));
      const okBtn = document.querySelector('.modal-mask .modal-actions button.primary') || document.querySelector('.modal-mask .modal-actions button:last-child');
      okBtn?.click();
      for (let i = 0; i < 60 && !captured; i++) await new Promise(r => setTimeout(r, 250));
      URL.createObjectURL = origCreate;
      let bytesLen = 0, zipChecks = null;
      if (captured) {
        const ab = await captured.arrayBuffer();
        bytesLen = ab.byteLength;
        for (let i = 0; i < 40 && !(S.JSZip && S.checkPivotPackage); i++) await new Promise(r => setTimeout(r, 250));
        if (S.JSZip && S.checkPivotPackage) {
          const zip = await S.JSZip.loadAsync(ab);
          const cdNames = Object.keys(zip.files).filter(n => /^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/.test(n));
          const cd = cdNames.length ? await zip.file(cdNames[0]).async('string') : '';
          const ptNames = Object.keys(zip.files).filter(n => /^xl\/pivotTables\/pivotTable\d+\.xml$/.test(n));
          const pt = ptNames.length ? await zip.file(ptNames[0]).async('string') : '';
          const errors = await S.checkPivotPackage(zip);
          zipChecks = {
            cdFields: (cd.match(/<cacheFields count="\d+">/) || [''])[0],
            groupedField: cd.includes('name="日期2"'),
            fieldGroupAttrs: (cd.match(/<fieldGroup par="\d+" base="\d+">/) || [''])[0],
            rangePr: (cd.match(/<rangePr [^>]*groupBy="months"[^>]*\/>/) || [''])[0],
            groupItems: (cd.match(/<groupItems count="\d+">[\s\S]*?<\/groupItems>/) || [''])[0],
            ptRowFields: (pt.match(/<rowFields[^>]*>[\s\S]*?<\/rowFields>/) || [''])[0],
            locRef: (pt.match(/location ref="[^"]*"/) || [''])[0],
            checkErrors: errors,
          };
        }
      }
      const doc = S.docs().find(d => d.name === '透视日期分组.xlsx');
      if (doc) {
        const p = S.closeDoc(doc.key);
        await new Promise(r => setTimeout(r, 400));
        const discard = [...document.querySelectorAll('.modal-actions button')].find(b => b.textContent === '不保存');
        discard?.click();
        await Promise.race([p, new Promise(r => setTimeout(r, 600))]);
      }
      return { created: created.created, before, byMonth: !!byMonth, byQuarter, byYear, previewOk, applied,
               after, undone, bytesLen, zipChecks };
    })()""")
    if isinstance(r, dict) and r.get("missing"):
        check(False, f"日期分组用例异常: {r}")
    elif isinstance(r, dict):
        check(r.get("created") == "PivotTablePV2C2", f"日期分组：会话表创建（{r.get('created')}）")
        b = r.get("before") or {}
        check(b.get("a1") == "行标签" and b.get("a2") == "2026-01-05", f"日期分组：改档前日期叶行（{b}）")
        check(bool(r.get("byMonth")) and bool(r.get("byQuarter")) and bool(r.get("byYear")), "日期分组：菜单给 按年/按季/按月 三档")
        check(bool(r.get("previewOk")), "日期分组：草稿预览按月桶（2026-01…2026-04）")
        check(bool(r.get("applied")), "日期分组：应用成功 toast")
        a = r.get("after") or {}
        check(a.get("a1") == "行标签" and a.get("b1") == "求和项:数量", f"日期分组：桶表头（{a.get('a1')} | {a.get('b1')}）")
        check(a.get("a2") == "2026-01" and a.get("b2") == "300", f"日期分组：1 月桶 300（{a.get('a2')}·{a.get('b2')}）")
        check(a.get("a3") == "2026-02" and a.get("b3") == "300", f"日期分组：2 月桶 300（{a.get('b3')}）")
        check(a.get("a4") == "2026-03" and a.get("b4") == "900", f"日期分组：3 月桶 900（{a.get('b4')}）")
        check(a.get("a5") == "2026-04" and a.get("b5") == "600", f"日期分组：4 月桶 600（{a.get('b5')}）")
        check(a.get("a6") == "总计" and a.get("b6") == "2100", f"日期分组：总计 2100（{a.get('a6')}·{a.get('b6')}）")
        u = r.get("undone") or {}
        check(u.get("a2") == "2026-01-05", f"日期分组：撤销一步回日期叶行（{u.get('a2')}）")
        zc = r.get("zipChecks") or {}
        check(bool(r.get("bytesLen")), f"日期分组：保存触发下载（{r.get('bytesLen')} 字节）")
        check(zc.get("cdFields") == '<cacheFields count="3">', f"日期分组：cacheFields count=2+1（{zc.get('cdFields')}）")
        check(bool(zc.get("groupedField")), "日期分组：追加 cacheField 日期2")
        check(zc.get("fieldGroupAttrs") == '<fieldGroup par="2" base="0">', f"日期分组：fieldGroup par=2 base=0（{zc.get('fieldGroupAttrs')}）")
        check(zc.get("rangePr") == '<rangePr autoStart="1" autoEnd="1" groupBy="months" startDate="2026-01-01T00:00:00" endDate="2026-04-18T00:00:00" groupInterval="1"/>', f"日期分组：rangePr 逐属性（{zc.get('rangePr')}）")
        check(zc.get("groupItems") == '<groupItems count="4"><d v="2026-01-01T00:00:00"/><d v="2026-02-01T00:00:00"/><d v="2026-03-01T00:00:00"/><d v="2026-04-01T00:00:00"/></groupItems>', f"日期分组：groupItems <d> 逐桶首日（{zc.get('groupItems')}）")
        check(zc.get("ptRowFields") == '<rowFields count="1"><field x="2"/></rowFields>', f"日期分组：rowFields 指追加字段（{zc.get('ptRowFields')}）")
        check(zc.get("locRef") == 'location ref="A1:B6"', f"日期分组：location 按桶数（{zc.get('locRef')}）")
        check(zc.get("checkErrors") == [], f"日期分组：checkPivotPackage 过（{zc.get('checkErrors')}）")
    else:
        check(False, f"日期分组用例异常: {r}")

    # 15.7d 大文件提示
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const snap = await S.getSnapshot();
      await S.loadSnapshot({ ...snap, __stats: { cells: 600000, rows: 100000, cols: 8 } }, '大文件提示.xlsx', null);
      await new Promise(r => setTimeout(r, 450));
      const text = document.querySelector('.large-file-notice')?.textContent ?? '';
      document.querySelector('.large-file-notice button:last-child')?.click();
      await new Promise(r => setTimeout(r, 200));
      const large = S.docs().find(d => d.name === '大文件提示.xlsx');
      if (large) { await S.closeDoc(large.key); await new Promise(r => setTimeout(r, 300)); }
      return { text, cleared: !document.querySelector('.large-file-notice') };
    })()""")
    check("600,000" in str(r.get("text")) and "大文件" in str(r.get("text")), f"大文件提示可见: {r.get('text')}")
    check(r.get("cleared"), "大文件提示可关闭")

    # 15.7d2 智能侧边栏（不是弹窗；焦点上下文 + 连接状态 + 关闭）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
      await new Promise(r => setTimeout(r, 350));
      const side = !!document.querySelector('.agent-sidebar');
      const modal = !!document.querySelector('.modal-mask');
      const empty = document.querySelector('.agent-empty-title')?.textContent ?? '';
      const ctxText = document.querySelector('.agent-ctx')?.textContent ?? '';
      const status = document.querySelector('.agent-conv-title')?.textContent ?? '';
      const connectHint = !!document.querySelector('.agent-empty-connect');
      document.querySelector('button[title="设置"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.settings-tab')].find(b => b.textContent.trim() === '智能')?.click();
      await new Promise(r => setTimeout(r, 300));
      const key = !!document.querySelector('.agent-key-input');
      const modes = [...document.querySelectorAll('.ai-settings .seg-btn')].map(x => x.textContent);
      const promptView = !!document.querySelector('.ai-prompt-view');
      document.querySelector('.settings-close')?.click();
      await new Promise(r => setTimeout(r, 200));
      const ctx = await S.agentRun('get_context', {});
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 250));
      return {
        side, modal, key, modes, promptView, empty, status, connectHint,
        ctxText, sheets: ctx?.sheets?.length ?? 0,
        closed: !document.querySelector('.agent-sidebar'),
        widened: !document.querySelector('.app.agent-open'),
        meta: (() => { const m = S.meta(); return { sheets: m?.sheets?.length ?? 0, header: m?.sheets?.[0]?.primary?.headerRow }; })(),
      };
    })()""")
    check(r.get("side") and not r.get("modal"), "智能侧边栏可打开（非弹窗）")
    check(r.get("key") and all(x in str(r.get("modes")) for x in ["问答", "审批", "自主"]) and r.get("promptView"), f"设置→智能：Key/权限/提示词: {r.get('modes')}")
    check("未连接" in str(r.get("status")) and r.get("connectHint"), f"侧栏显示未连接引导: {r.get('status')}")
    check("焦点" in str(r.get("ctxText")) and int(r.get("sheets") or 0) > 0, f"侧栏上下文胶囊 + 工具上下文: {r.get('ctxText')}")
    check(r.get("closed") and r.get("widened"), "智能侧边栏可关闭并恢复布局")
    check(int((r.get("meta") or {}).get("sheets") or 0) > 0 and (r.get("meta") or {}).get("header") == 0, f"元数据索引可读: {r.get('meta')}")

    # 15.7d3 AI 侧栏：mock provider 跑通「工具调用 → 确认 → 执行 → 撤销」
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      // 默认“自主”不弹确认；本测试切到“审批”验证确认卡
      document.querySelector('button[title="设置"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.settings-tab')].find(b => b.textContent.trim() === '智能')?.click();
      await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.seg-btn')].find(b => b.textContent === '审批')?.click();
      await new Promise(r => setTimeout(r, 200));
      document.querySelector('.settings-close')?.click();
      await new Promise(r => setTimeout(r, 250));
      const wb = S.api.getActiveWorkbook();
      const sh0 = wb.getSheetByName('测试') || wb.getActiveSheet();
      wb.setActiveSheet(sh0);
      S.agentMock = async (opts) => {
        const last = opts.messages[opts.messages.length - 1];
        if (last && last.role === 'tool') {
          return { choices: [{ message: { role: 'assistant', content: '已把 A1 加粗。' } }] };
        }
        return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
          id: 'call_1', type: 'function',
          function: { name: 'task', arguments: JSON.stringify({ task: 'format-style', params: { range: 'B2:C3', style: { bold: true } } }) }
        }] } }] };
      };
      document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '把 A1 加粗');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 120));
      document.querySelector('.agent-composer .agent-btn.primary')?.click();
      for (let i = 0; i < 40 && !document.querySelector('.agent-confirm'); i++) await new Promise(r => setTimeout(r, 100));
      const hasConfirm = !!document.querySelector('.agent-confirm');
      document.querySelector('.agent-confirm .agent-btn.primary')?.click();
      let text = '';
      for (let i = 0; i < 50; i++) {
        await new Promise(r => setTimeout(r, 120));
        const msgs = [...document.querySelectorAll('.agent-msg.assistant .md')];
        if (msgs.length) { text = msgs[msgs.length - 1].textContent || ''; break; }
      }
      const sh = S.api.getActiveWorkbook().getActiveSheet();
      const boldAfter = (() => { try { return !!sh.getRange(1,1,1,1).getCellStyle().bold; } catch(e) { return String(e); } })();
      const undoBtn = !!document.querySelector('.agent-undo');
      document.querySelector('.agent-undo')?.click();
      await new Promise(r => setTimeout(r, 300));
      const boldUndone = (() => { try { return !!sh.getRange(1,1,1,1).getCellStyle().bold; } catch(e) { return String(e); } })();
      delete S.agentMock;
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { hasConfirm, text, boldAfter, undoBtn, boldUndone, cleared: !S.agentMock };
    })()""")
    check(r.get("hasConfirm"), "AI 写操作先弹确认卡")
    check("加粗" in str(r.get("text")), f"确认后工具执行并回复: {str(r.get('text'))[:40]}")
    check(r.get("boldAfter") is True, f"工具生效：A1 加粗={r.get('boldAfter')}")
    check(r.get("undoBtn"), "结果可撤销")
    check(r.get("boldUndone") is False, f"撤销恢复: {r.get('boldUndone')}")

    # 15.7d4 Markdown 渲染 + 表格/消息复制
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      S.agentMock = async () => ({ choices: [{ message: { role: 'assistant', content: ['**完成**', '', '| 区域 | 金额 |', '| --- | --- |', '| 华东 | 100 |', '| 华南 | 200 |', '', '- 第一项', '', '`=SUM(A1:A2)`'].join(String.fromCharCode(10)) } }] });
      document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
      await new Promise(r => setTimeout(r, 350));
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '给我个汇总'); ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      document.querySelector('.agent-composer .agent-btn.primary')?.click();
      await new Promise(r => setTimeout(r, 700));
      const md = document.querySelector('.agent-msg.assistant .md');
      const out = {
        strong: !!md?.querySelector('strong'),
        table: !!md?.querySelector('table'),
        rows: md?.querySelectorAll('table tbody tr').length ?? 0,
        copyTable: !!md?.querySelector('.md-table .md-copy'),
        msgCopy: document.querySelectorAll('.agent-msg .agent-role .md-copy').length,
        text: md?.textContent?.slice(0, 40) ?? '',
      };
      delete S.agentMock;
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      return out;
    })()""")
    check(r.get("strong") and r.get("table") and r.get("copyTable"), f"Markdown 渲染：粗体/表格/复制按钮 {r}")
    check(int(r.get("rows") or 0) == 2 and int(r.get("msgCopy") or 0) >= 2, f"表格 2 行 + 消息复制 {r}")

    # 15.7d5 图表任务：创建 / 列表
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('图表测试', 200, 6);
      t.getRange(0, 0, 4, 2).setValues([['类别', '值'], ['A', 10], ['B', 20], ['C', 30]]);
      wb.setActiveSheet(t);
      await new Promise(r => setTimeout(r, 400));
      const c = await S.runTask('chart-create', { sheet: '图表测试', range: 'A1:B4', kind: 'bar', title: '测试图' });
      const list = await S.runTask('chart-list', {});
      return { id: c.id, title: c.title, count: list.charts.length, range: c.range };
    })()""")
    check(r.get("id") and r.get("title") == "测试图" and int(r.get("count") or 0) >= 1, f"图表任务创建/列表: {r}")

    # 15.7d6 滚动到区域任务
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const sh = wb.getSheetByName('图表测试') || wb.getActiveSheet();
      const data = [['行号', '值']];
      for (let i = 1; i <= 150; i++) data.push([i, i * 2]);
      sh.getRange(0, 0, data.length, 2).setValues(data);
      wb.setActiveSheet(sh);
      await new Promise(r => setTimeout(r, 300));
      const r = await S.runTask('scroll-to', { range: 'A40:A50' });
      return { visible: r.visible, row: r.row };
    })()""")
    check(int(r.get("row") or 0) == 39 and "A40" in str(r.get("visible")), f"滚动到区域任务: {r}")

    # 15.7d7 技能中心：打开/列表/启用
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      document.querySelector('button[aria-label="打开技能中心"]')?.click();
      await new Promise(r => setTimeout(r, 400));
      const open = !!document.querySelector('.skill-modal');
      const items = document.querySelectorAll('.skill-item').length;
      document.querySelector('.skill-check')?.click();
      await new Promise(r => setTimeout(r, 200));
      const saved = JSON.parse(localStorage.getItem('sheetpi.skills.v1') || '[]');
      const enabled = saved.filter(s => s.enabled).length;
      document.querySelector('.skill-head-actions button:last-child')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { open, items, enabled };
    })()""")
    check(r.get("open") and int(r.get("items") or 0) >= 2 and int(r.get("enabled") or 0) >= 1, f"技能中心：打开/列表/启用 {r}")

    # 15.7d8 引用解析：/技能 @工作表 #表!区域
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; let cap = null;
      S.agentMock = async (o) => { cap = o.messages; return { choices: [{ message: { role: 'assistant', content: 'ok' } }] }; };
      document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '用 /表格体检 检查 @测试 的 #测试!A1:E7 区域');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      document.querySelector('.agent-composer .agent-btn.primary')?.click();
      for (let i = 0; i < 30 && !cap; i++) await new Promise(r => setTimeout(r, 100));
      delete S.agentMock;
      const user = String((cap || []).filter(m => m.role === 'user').map(m => m.content).join(''));
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { skill: user.includes('[引用技能]'), sheet: user.includes('[引用工作表]'), range: user.includes('[引用区域]') };
    })()""")
    check(r.get("skill") and r.get("sheet") and r.get("range"), f"引用解析 /技能 @表 #表!区域 {r}")

    # 15.7d9 对话创建技能
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; let round = 0; let tool = null;
      S.agentMock = async (o) => {
        round++;
        if (round === 1) return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 's1', type: 'function', function: { name: 'skill_op', arguments: JSON.stringify({ action: 'create', name: '测试技能', summary: '测试', body: '步骤' }) } }] } }] };
        tool = (o.messages || []).filter(m => m.role === 'tool').pop();
        return { choices: [{ message: { role: 'assistant', content: '技能已创建，是否启用？' } }] };
      };
      document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      const mb = document.querySelector('.agent-status-mode');
      for (let i = 0; i < 3 && mb && mb.textContent !== '自主'; i++) { mb.click(); await new Promise(r => setTimeout(r, 100)); }
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '把这个做成技能'); ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      document.querySelector('.agent-composer .agent-btn.primary')?.click();
      for (let i = 0; i < 40 && !tool; i++) await new Promise(r => setTimeout(r, 100));
      delete S.agentMock;
      const saved = JSON.parse(localStorage.getItem('sheetpi.skills.v1') || '[]');
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { has: saved.some(s => s.name === '测试技能'), created: String(tool?.content || '').includes('created') };
    })()""")
    check(r.get("has") and r.get("created"), f"对话创建技能 {r}")

    # 15.7d10 批量列宽/行高
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('尺寸测试', 200, 10);
      wb.setActiveSheet(t);
      await new Promise(r => setTimeout(r, 300));
      const col = await S.runTask('resize', { target: 'col', range: 'A:J', size: 6, sheet: '尺寸测试' });
      const row = await S.runTask('resize', { target: 'row', range: '49:200', size: 20, sheet: '尺寸测试' });
      return { col: col.count, row: row.count, w: t.getColumnWidth(0), h: t.getRowHeight(60) };
    })()""")
    check(int(r.get("col") or 0) == 10 and int(r.get("row") or 0) == 152 and int(r.get("h") or 0) == 20 and int(r.get("w") or 0) in (6, 20), f"批量列宽/行高: {r}")

    # 15.7e SQLite 只读数据窗口
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('SQL测试', 20, 4);
      t.getRange(0, 0, 4, 3).setValues([['名称', '数量', '金额'], ['a', 1, 10], ['b', 2, 20], ['c', 3, 30]]);
      wb.setActiveSheet(t);
      await new Promise(r => setTimeout(r, 300));
      t.setActiveRange(t.getRange(0, 0, 4, 3));
      document.querySelector('button[title*="只读数据窗口"]')?.click();
      await new Promise(r => setTimeout(r, 1200));
      const modal = !!document.querySelector('.data-query-modal');
      const tableRows = document.querySelectorAll('.dq-table tbody tr').length;
      const headerTexts = [...document.querySelectorAll('.dq-table th')].map(th => th.textContent);
      const input = document.querySelector('.dq-sql');
      const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      const runSql = async (q) => {
        setter.call(input, q); input.dispatchEvent(new Event('input', { bubbles: true }));
        [...document.querySelectorAll('.dq-toolbar button')].find(b => b.textContent === '运行')?.click();
        await new Promise(r => setTimeout(r, 600));
        return document.querySelector('.dq-table tbody tr td')?.textContent ?? '';
      };
      const textareaRows = document.querySelector('.dq-sql')?.tagName === 'TEXTAREA' ? document.querySelector('.dq-sql').rows : 0;
      // 自动联想：输入 SELECT 后应出现字段建议，点击后插入
      setter.call(input, 'SELECT '); input.setSelectionRange(7, 7);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 220));
      const suggestCount = document.querySelectorAll('.dq-suggest-item').length;
      const colSuggest = [...document.querySelectorAll('.dq-suggest-item')].find(b => b.textContent.includes('数量') || b.textContent.includes('c1'));
      colSuggest?.click();
      await new Promise(r => setTimeout(r, 120));
      const completedSql = document.querySelector('.dq-sql')?.value ?? '';
      const sheetCount = document.querySelectorAll('.dq-sheet').length;
      const secondSheet = document.querySelectorAll('.dq-sheet')[1];
      const secondName = secondSheet?.querySelector('.dq-sheet-name')?.textContent ?? '';
      secondSheet?.click();
      await new Promise(r => setTimeout(r, 450));
      const previewRows = document.querySelectorAll('.dq-preview-table tbody tr').length;
      const previewName = document.querySelector('.dq-preview-head b')?.textContent ?? '';
      const previewAliases = [...document.querySelectorAll('.dq-preview-alias-row td')].map(td => td.textContent);
      const count = await runSql('SELECT COUNT(*) AS n FROM data');
      const byName = await runSql('SELECT COUNT(*) AS n FROM data WHERE 数量 = 2');
      const byAlias = await runSql('SELECT COUNT(*) AS n FROM data WHERE c1 = 2');
      // 保存到新工作表
      document.querySelector('.dq-save-btn')?.click();
      await new Promise(r => setTimeout(r, 150));
      [...document.querySelectorAll('.dq-save-panel button')].find(b => b.textContent === '保存')?.click();
      await new Promise(r => setTimeout(r, 900));
      const qsheet = wb.getSheetByName('查询');
      const savedSheet = !!qsheet;
      const savedHeader = qsheet?.getRange(0, 0).getValue?.() ?? null;
      // 再保存到指定单元格 H1
      document.querySelector('.dq-save-btn')?.click();
      await new Promise(r => setTimeout(r, 150));
      const cellRadio = [...document.querySelectorAll('.dq-save-panel input[type=radio]')][1];
      cellRadio?.click();
      const cellInput = document.querySelector('.dq-cell-input');
      const iset = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      iset.call(cellInput, 'H1'); cellInput.dispatchEvent(new Event('input', { bubbles: true }));
      [...document.querySelectorAll('.dq-save-panel button')].find(b => b.textContent === '保存')?.click();
      await new Promise(r => setTimeout(r, 900));
      const cellSaved = qsheet?.getRange(0, 7).getValue?.() ?? null;
      await runSql('SELECT * FROM data WHERE 数量 = 999');
      const zeroHint = !!document.querySelector('.dq-zero-hint');
      document.querySelector('.data-query-modal .settings-close')?.click();
      await new Promise(r => setTimeout(r, 250));
      return { modal, tableRows, headerTexts, textareaRows, suggestCount, completedSql, sheetCount, previewRows, previewAliases, secondName, previewName, count, byName, byAlias, savedSheet, savedHeader, cellSaved, zeroHint, closed: !document.querySelector('.data-query-modal') };
    })()""")
    check(r.get("modal") and r.get("tableRows") == 3, f"SQLite 窗口打开并预览: {r.get('tableRows')}")
    check(str(r.get("textareaRows")) == "3", f"SQL 编辑器默认 3 行: {r.get('textareaRows')}")
    check(int(r.get("suggestCount") or 0) > 0, f"SQL 字段自动联想: {r.get('suggestCount')}")
    check("数量" in str(r.get("completedSql")) or "c1" in str(r.get("completedSql")), f"联想可插入字段: {r.get('completedSql')}")
    check(int(r.get("sheetCount") or 0) >= 2, f"SQL 窗口显示全部 sheet: {r.get('sheetCount')}")
    check(int(r.get("previewRows") or 0) > 0, f"点击 sheet 可预览表格: {r.get('previewRows')}")
    check(str(r.get("previewName")) == str(r.get("secondName")), f"点击 sheet 切换预览: {r.get('secondName')} -> {r.get('previewName')}")
    check(str(r.get("count")) == "3", f"SQLite COUNT 查询: {r.get('count')}")
    check(any("数量" in str(h) for h in (r.get("headerTexts") or [])), f"查询结果显示真实列名: {r.get('headerTexts')}")
    check("c1" in (r.get("previewAliases") or []), f"预览表头显示 cN 映射: {r.get('previewAliases')}")
    check(str(r.get("byName")) == "1", f"SQL 支持原列名: {r.get('byName')}")
    check(str(r.get("byAlias")) == "1", f"SQL 支持 cN 别名: {r.get('byAlias')}")
    check(r.get("savedSheet") and str(r.get("savedHeader")) == "n", f"SQL 结果可保存到新工作表: {r.get('savedHeader')}")
    check(str(r.get("cellSaved")) == "n", f"SQL 结果可写入指定单元格 H1: {r.get('cellSaved')}")
    check(r.get("zeroHint"), "0 行查询显示诊断提示")
    check(r.get("closed"), "SQLite 窗口可关闭")

    # 15.7f 自定义公式 PIVOT / WHERE
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('公式测试', 20, 10);
      t.getRange(0, 0, 4, 3).setValues([
        ['部门', '月份', '金额'],
        ['A', '1', '1,000.00'],
        ['A', '2', '2,000.00'],
        ['B', '1', '500.00'],
      ]);
      await new Promise(r => setTimeout(r, 250));
      t.getRange(0, 4).setFormula('=PIVOT(A1:C4,"部门","","金额","sum",TRUE)');
      t.getRange(0, 6).setFormula('=WHERE(A1:C4,"部门","=","A",FALSE)');
      await new Promise(r => setTimeout(r, 1800));
      const pv = t.getRange(0, 4, 3, 2).getValues();
      const wh = t.getRange(0, 6, 3, 3).getValues();
      const whDisp = t.getRange(1, 8).getDisplayValue?.() ?? '';
      return { pv, wh, whDisp };
    })()""")
    pv = r.get("pv") or []
    wh = r.get("wh") or []
    check(len(pv) >= 3 and str(pv[0][0]) == "部门" and str(pv[1][0]) == "A" and float(pv[1][1]) == 3000, f"PIVOT 分组汇总: {pv}")
    check(len(wh) >= 3 and str(wh[0][0]) == "部门" and str(wh[1][0]) == "A" and float(wh[1][2]) == 1000, f"WHERE 筛选行: {wh}")

    # 15.7g 公式自动修正 / Ctrl+A 扩展数据区
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      // 清理可能残留的侧栏/弹窗，避免遮挡公式栏
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      document.querySelector('.skill-head-actions button:last-child')?.click();
      document.querySelector('.settings-close')?.click();
      await new Promise(r => setTimeout(r, 250));
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('输入修正', 12, 10);
      t.getRange(0, 0, 4, 3).setValues([
        ['部门', '月份', '金额'],
        ['A', '1', '1,000.00'],
        ['A', '2', '2,000.00'],
        ['B', '1', '500.00'],
      ]);
      t.setActiveRange(t.getRange(0, 4));
      await new Promise(r => setTimeout(r, 300));
      const input = document.querySelector('.fb-formula-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(input, '=PIVOT(A1:C4，部门，，金额，sum，TRUE)');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 250));
      const fixModal = !!document.querySelector('.formula-fix-modal');
      [...document.querySelectorAll('.formula-fix-modal button')].find(b => b.textContent === '使用修正公式')?.click();
      await new Promise(r => setTimeout(r, 1200));
      const formula = t.getRange(0, 4).getFormula?.() ?? '';
      // 同一个 PIVOT 选择“只写入结果值”（覆盖 E1 的公式）
      t.setActiveRange(t.getRange(0, 4));
      await new Promise(r => setTimeout(r, 200));
      setter.call(input, '=PIVOT(A1:C4,"部门","","金额","sum",TRUE)');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 250));
      document.querySelector('.formula-fix-keep input')?.click();
      [...document.querySelectorAll('.formula-fix-modal button')].find(b => b.textContent === '使用修正公式')?.click();
      await new Promise(r => setTimeout(r, 700));
      const valuesFormula = t.getRange(0, 4).getFormula?.() ?? '';
      const valuesData = t.getRange(0, 4, 3, 2).getValues();
      // 单独建表测 Ctrl+A
      const q = wb.create('选择测试', 12, 8);
      q.getRange(0, 0, 4, 3).setValues([['a','b','c'],['1','2','3'],['4','5','6'],['7','8','9']]);
      q.setActiveRange(q.getRange(1, 1));
      await new Promise(r => setTimeout(r, 200));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 250));
      const ir = q.getSelection?.()?.getActiveRange?.()?.getRange?.();
      return { formula, fixModal, valuesFormula, valuesData, rows: ir ? ir.endRow - ir.startRow + 1 : 0, cols: ir ? ir.endColumn - ir.startColumn + 1 : 0 };
    })()""")
    check(r.get("fixModal"), "公式修正后弹窗确认")
    check('"' in str(r.get("formula")) and "部门" in str(r.get("formula")), f"公式自动补引号: {r.get('formula')}")
    check(not str(r.get("valuesFormula") or "").startswith("=") and len(r.get("valuesData") or []) == 3, f"取消保留公式后写入结果值: {r.get('valuesFormula')} / {r.get('valuesData')}")
    check(int(r.get("rows") or 0) == 4 and int(r.get("cols") or 0) == 3, f"Ctrl+A 扩展数据区: {r.get('rows')}x{r.get('cols')}")

    # 15.8 命名递增 / 最近打开弹层（Portal 不被裁剪）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      document.querySelector('.tab-add')?.click();
      await new Promise(r => setTimeout(r, 900));
      const clock = [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').includes('最近'));
      clock?.click(); await new Promise(r => setTimeout(r, 350));
      const pop = document.querySelector('.popover');
      const inBody = pop ? pop.parentElement === document.body : false;
      document.body.click(); await new Promise(r => setTimeout(r, 250));
      return { names: S.docs().map(d => d.name), inBody };
    })()""")
    check("工作簿1.xlsx" in r["names"] and "工作簿2.xlsx" in r["names"], f"新建命名递增: {r['names'][-3:]}")
    check(bool(r["inBody"]), "最近打开弹层挂在 body 上（不被顶栏裁剪）")

    # 15.9 合并/边框/冻结/色板/剪贴板/填充/美化表头/清除
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const out = {};
      const sheet = S.api.getActiveWorkbook().getActiveSheet();
      const fb = (prefix) => [...document.querySelectorAll('.formatbar button[title]')]
        .find(b => b.getAttribute('title').startsWith(prefix));
      // 合并 → 拆分
      sheet.setActiveRange(sheet.getRange(9, 0, 1, 2));
      await new Promise(r => setTimeout(r, 250));
      fb('合并').click(); await new Promise(r => setTimeout(r, 450));
      out.merged = !!sheet.getCellMergeData(9, 0);
      sheet.setActiveRange(sheet.getRange(9, 0, 1, 2));
      fb('合并').click(); await new Promise(r => setTimeout(r, 450));
      out.unmerged = !sheet.getCellMergeData(9, 0);
      // 边框加 → 清
      sheet.setActiveRange(sheet.getRange(10, 0));
      fb('边框').click(); await new Promise(r => setTimeout(r, 500));
      out.borderAdded = Object.keys(sheet.getRange(10, 0).getCellStyle()?.border ?? {}).length > 0;
      fb('边框').click(); await new Promise(r => setTimeout(r, 700));
      out.borderCleared = Object.keys(sheet.getRange(10, 0).getCellStyle()?.border ?? {}).length === 0;
      // 冻结菜单
      fb('冻结').click(); await new Promise(r => setTimeout(r, 350));
      out.freezeItems = [...document.querySelectorAll('.popover-item')].map(e => e.textContent);
      [...document.querySelectorAll('.popover-item')].find(e => e.textContent.includes('首列'))?.click();
      await new Promise(r => setTimeout(r, 500));
      const fr = sheet.getFrozenColumnRange?.();
      out.frozenCol = fr ? fr.startColumn : null;
      // 色板（先选中一个已知单元格）
      sheet.getRange(1, 1).setValue('色板测试');
      sheet.setActiveRange(sheet.getRange(1, 1));
      await new Promise(r => setTimeout(r, 300));
      document.querySelector('.formatbar .fb-color')?.click(); await new Promise(r => setTimeout(r, 350));
      out.swatches = document.querySelectorAll('.palette-swatch').length;
      document.querySelectorAll('.palette-swatch')[7]?.click();
      await new Promise(r => setTimeout(r, 400));
      out.fontColor = sheet.getRange(1, 1).getCellStyle()?.color?.rgb;
      // 剪贴板 copy / paste（先写入已知内容）
      sheet.getRange(0, 0).setValue('甲');
      sheet.getRange(0, 1).setValue('乙');
      sheet.setActiveRange(sheet.getRange(0, 0, 1, 2));
      await new Promise(r => setTimeout(r, 300));
      const dt = new DataTransfer();
      document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
      out.copied = dt.getData('text/plain');
      const TB = String.fromCharCode(9), NL = String.fromCharCode(10);
      const dt2 = new DataTransfer(); dt2.setData('text/plain', ['X1' + TB + 'X2', 'Y1' + TB + 'Y2'].join(NL));
      sheet.setActiveRange(sheet.getRange(20, 0));
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt2, bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 450));
      out.pasted = [sheet.getRange(20, 0).getDisplayValue(), sheet.getRange(20, 1).getDisplayValue(), sheet.getRange(21, 0).getDisplayValue()];
      // Cmd+Enter 填充
      sheet.setActiveRange(sheet.getRange(22, 0, 3, 1));
      const input = document.querySelector('.fb-formula-input');
      const proto = input.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      input.focus(); setter.call(input, '批量'); input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
      await new Promise(r => setTimeout(r, 450));
      out.fillEnter = [22, 23, 24].map(rw => sheet.getRange(rw, 0).getDisplayValue());
      // Cmd+D
      sheet.getRange(5, 4).setValue('复制我');
      sheet.setActiveRange(sheet.getRange(5, 4, 3, 1));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', metaKey: true, bubbles: true }));
      await new Promise(r => setTimeout(r, 450));
      out.fillDown = [5, 6, 7].map(rw => sheet.getRange(rw, 4).getDisplayValue());
      // 一键美化表头
      sheet.setActiveRange(sheet.getRange(0, 0, 4, 5));
      [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').startsWith('一键美化表头'))?.click();
      await new Promise(r => setTimeout(r, 600));
      const h = sheet.getRange(0, 0).getCellStyle();
      out.beautify = { bg: h?.background?.rgb, color: h?.color?.rgb, bold: !!h?.bold };
      // 清除内容 / 格式
      sheet.getRange(2, 4).setValue('清除测试');
      sheet.getRange(2, 4).setFontWeight('bold');
      sheet.setActiveRange(sheet.getRange(2, 4));
      fb('清除').click(); await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.popover-item')].find(e => e.textContent === '清除格式')?.click();
      await new Promise(r => setTimeout(r, 500));
      out.clearFormat = { value: sheet.getRange(2, 4).getDisplayValue(), bold: !!sheet.getRange(2, 4).getCellStyle()?.bold };
      fb('清除').click(); await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.popover-item')].find(e => e.textContent === '清除内容')?.click();
      await new Promise(r => setTimeout(r, 500));
      out.clearContent = sheet.getRange(2, 4).getDisplayValue();
      return out;
    })()""")
    check(bool(r["merged"]) and bool(r["unmerged"]), "合并按钮可切换为拆分")
    check(bool(r["borderAdded"]) and bool(r["borderCleared"]), "边框按钮可加可清")
    check(all(k in r["freezeItems"] for k in ["冻结首行", "冻结首列", "冻结到当前行", "冻结到当前列", "冻结到当前行和列", "取消冻结"]), f"冻结菜单项: {r['freezeItems']}")
    check(r.get("frozenCol") == 0, f"冻结首列生效: {r.get('frozenCol')}")
    check(r.get("swatches", 0) >= 20, f"预设色板: {r.get('swatches')} 色")
    check(str(r.get("fontColor")).lower().endswith("e5484d"), f"色板应用字体色: {r.get('fontColor')}")
    check(r.get("copied") == "甲\t乙", f"复制到剪贴板: {r.get('copied')!r}")
    check(r["pasted"] == ["X1", "X2", "Y1"], f"粘贴生效: {r['pasted']}")
    check(r["fillEnter"] == ["批量", "批量", "批量"], f"Cmd+Enter 填充: {r['fillEnter']}")
    check(r["fillDown"] == ["复制我", "复制我", "复制我"], f"Cmd+D 向下填充: {r['fillDown']}")
    check(str(r["beautify"]["bg"]).lower().endswith("1f2937") and str(r["beautify"]["color"]).lower().endswith("ffffff") and r["beautify"]["bold"], f"美化表头: {r['beautify']}")
    check(r["clearFormat"] == {"value": "清除测试", "bold": False}, f"清除格式保留内容: {r['clearFormat']}")
    check(r["clearContent"] == "", f"清除内容: {r['clearContent']!r}")

    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const sheet = S.api.getActiveWorkbook().getActiveSheet();
      sheet.getRange(3, 4).setValue('全部清除');
      sheet.getRange(3, 4).setFontWeight('bold');
      sheet.setActiveRange(sheet.getRange(3, 4));
      await new Promise(r => setTimeout(r, 300));
      const fb = (prefix) => [...document.querySelectorAll('.formatbar button[title]')].find(b => b.getAttribute('title').startsWith(prefix));
      fb('清除').click(); await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.popover-item')].find(e => e.textContent === '全部清除')?.click();
      await new Promise(r => setTimeout(r, 500));
      return { value: sheet.getRange(3, 4).getDisplayValue(), bold: !!sheet.getRange(3, 4).getCellStyle()?.bold };
    })()""")
    check(r["value"] == "" and not r["bold"], f"全部清除（内容+格式）: {r}")

    # 15.10 数据工具：条件格式 / 重复标记 / 描述统计 / 格式刷
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const out = {};
      const sheet = S.api.getActiveWorkbook().getActiveSheet();
      sheet.getRange(0, 0, 5, 2).setValues([['名称', '值'], ['a', 10], ['b', 20], ['a', 30], ['c', 5]]);
      await new Promise(r => setTimeout(r, 400));
      const tools = () => [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').startsWith('数据工具'));
      const item = (t) => [...document.querySelectorAll('.popover-item')].find(e => e.textContent.includes(t));
      // 条件格式
      sheet.setActiveRange(sheet.getRange(1, 1, 4, 1));
      tools().click(); await new Promise(r => setTimeout(r, 300));
      item('越大越红')?.click(); await new Promise(r => setTimeout(r, 500));
      out.scale = [1, 2, 3, 4].map(rw => sheet.getRange(rw, 1).getCellStyle()?.background?.rgb);
      // 重复标记
      sheet.setActiveRange(sheet.getRange(1, 0, 4, 1));
      tools().click(); await new Promise(r => setTimeout(r, 300));
      item('标记重复')?.click(); await new Promise(r => setTimeout(r, 500));
      out.dup = [1, 2, 3, 4].map(rw => !!sheet.getRange(rw, 0).getCellStyle()?.background?.rgb);
      // 描述统计
      sheet.setActiveRange(sheet.getRange(0, 0, 6, 2));
      tools().click(); await new Promise(r => setTimeout(r, 300));
      item('描述统计')?.click(); await new Promise(r => setTimeout(r, 900));
      const st = S.api.getActiveWorkbook().getSheetByName('描述统计');
      out.stats = st ? st.getRange(0, 0, 2, 10).getDisplayValues() : null;
      // 格式刷
      const a1 = S.api.getActiveWorkbook().getSheetByName('测试')?.getRange(0, 0) ?? sheet.getRange(0, 0);
      a1.setFontWeight('bold').setBackgroundColor('#ff0000');
      sheet.setActiveRange(a1); await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.formatbar button[title]')].find(b => b.getAttribute('title').startsWith('格式刷'))?.click();
      await new Promise(r => setTimeout(r, 300));
      sheet.setActiveRange(sheet.getRange(0, 2));
      document.querySelector('.univer-container canvas').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await new Promise(r => setTimeout(r, 600));
      out.painter = { bold: !!sheet.getRange(0, 2).getCellStyle()?.bold, bg: sheet.getRange(0, 2).getCellStyle()?.background?.rgb };
      return out;
    })()""")
    c = r["scale"]
    check(len(c) == 4 and all(c), f"条件格式着色: {c}")
    check(r["dup"] == [True, False, True, False], f"重复值标记: {r['dup']}")
    check(bool(r.get("stats")) and r["stats"][0][0] == "列" and r["stats"][1][0] == "名称", f"描述统计表: {r.get('stats', [])[:1]}")
    check(bool(r["painter"]["bold"]) and str(r["painter"]["bg"]).endswith("ff0000"), f"格式刷: {r['painter']}")
    # 恢复默认界面设置，避免影响后续
    evalexpr("""(() => { localStorage.removeItem('sheetpi.ui'); return true; })()""")

    # 15.11 汇总表多字段分组（行/列多选）与弹窗多选 UI
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const sheet = wb.getActiveSheet();
      sheet.getRange(0, 0, 5, 3).setValues([
        ['名称', '城市', '金额'],
        ['苹果', '北京', 10],
        ['香蕉', '上海', 20],
        ['苹果', '上海', 30],
        ['橙子', '北京', 40],
      ]);
      await new Promise(r => setTimeout(r, 400));
      sheet.setActiveRange(sheet.getRange(0, 0, 5, 3));
      await new Promise(r => setTimeout(r, 900));
      const multi = S.buildSummary({ rowFields: [0, 1], colFields: [1], valueField: 2, agg: 'sum' });
      await new Promise(r => setTimeout(r, 1000));
      const sum = S.api.getActiveWorkbook().getSheetByName(multi.sheetName);
      const grid = sum.getRange(0, 0, 6, 5).getDisplayValues();
      // 弹窗 UI
      const t2 = S.api.getActiveWorkbook().getSheetByName('Sheet1') ?? S.api.getActiveWorkbook().getSheetByName('测试');
      const target = S.api.getActiveWorkbook().getActiveSheet();
      target.setActiveRange(target.getRange(0, 0, 5, 3));
      await new Promise(r => setTimeout(r, 700));
      [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').includes('汇总表'))?.click();
      await new Promise(r => setTimeout(r, 500));
      const fieldBtns = [...document.querySelectorAll('.modal .field-chip-btn')];
      const badges = [...document.querySelectorAll('.modal .chip-badges')];
      const checkedCount = badges.length;
      const chips = fieldBtns; const groups = fieldBtns.length;
      const typeRows = fieldBtns.map((el) => ({
        name: el.textContent,
        num: el.classList.contains('num'),
      }));
      const legend = document.querySelector('.field-cloud-hint')?.textContent ?? '';
      [...document.querySelectorAll('.modal button')].find(b => b.textContent === '取消')?.click();
      return { multi, grid, groups, chips: chips.length, checkedCount, typeRows, legend };
    })()""")
    check(r["multi"]["rowKeys"] == 4 and r["multi"]["colKeys"] == 2, f"多字段汇总分组: {r['multi']}")
    check(r["grid"][0][:4] == ["名称", "城市", "北京", "上海"] and r["grid"][0][4] == "总计", f"多字段表头: {r['grid'][0]}")
    check(r["grid"][1][:3] == ["苹果", "北京", "10.00"] and r["grid"][5][2] == "50.00", f"多字段结果: {r['grid'][1]} / 总计 {r['grid'][5]}")
    check(r["groups"] >= 3 and r["chips"] >= 3, f"汇总额弹窗字段云: fields={r['groups']}")
    check(r["checkedCount"] == 0, f"默认不选任何角色: {r['checkedCount']}")
    check(any(x["num"] for x in r["typeRows"]) and any(not x["num"] for x in r["typeRows"]), f"数值/文本类型标记: {[x['name'] for x in r['typeRows']]}")
    check("文本型" in str(r.get("legend")) and "数值型" in str(r.get("legend")), "数值/文本提示已由图例覆盖")
    check("默认计数" in str(r.get("legend")), f"类型图例: {r.get('legend')}")

    # 15.12 标签命名唯一 + 弹层自动关闭
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const out = {};
      for (let i = 0; i < 2; i++) { document.querySelector('.tab-add')?.click(); await new Promise(r => setTimeout(r, 500)); }
      const names = S.docs().map(d => d.name);
      out.unique = new Set(names).size === names.length;
      const b = await fetch('/test-assets/test.xlsx').then(r => r.arrayBuffer());
      const snap = await S.xlsxToSnapshot(b);
      await S.loadSnapshot(snap, '重名测试.xlsx', null); await new Promise(r => setTimeout(r, 700));
      await S.loadSnapshot(snap, '重名测试.xlsx', null); await new Promise(r => setTimeout(r, 700));
      out.dup = S.docs().map(d => d.name).filter(n => n.includes('重名测试'));
      // 弹层：Esc / 点击外部关闭
      const clock = [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').includes('最近'));
      clock.click(); await new Promise(r => setTimeout(r, 300));
      clock.click(); await new Promise(r => setTimeout(r, 300));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise(r => setTimeout(r, 300));
      out.esc = !document.querySelector('.popover');
      clock.click(); await new Promise(r => setTimeout(r, 300));
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await new Promise(r => setTimeout(r, 300));
      out.outside = !document.querySelector('.popover');
      clock.click(); await new Promise(r => setTimeout(r, 300));
      clock.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 950));
      out.hoverAway = !document.querySelector('.popover');
      return out;
    })()""")
    check(bool(r["unique"]), "新建标签名唯一")
    check(r["dup"] == ["重名测试.xlsx", "重名测试 (2).xlsx"], f"同名文件自动编号: {r['dup']}")
    check(bool(r["esc"]), "Esc 关闭弹层")
    check(bool(r["outside"]), "点击外部关闭弹层")
    check(bool(r["hoverAway"]), "鼠标移开自动收起弹层")

    # 15.13 悬停即展开：字体颜色 / 水平对齐（mouseover → 面板，Esc 收起）
    r = evalexpr("""(async () => {
      const out = {};
      const color = document.querySelector('.formatbar .fb-color');
      color.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 400));
      out.swatches = document.querySelectorAll('.palette-swatch').length;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise(r => setTimeout(r, 300));
      out.paletteClosed = document.querySelectorAll('.palette-swatch').length === 0;
      const align = [...document.querySelectorAll('.formatbar button[title]')].find(x => x.getAttribute('title').startsWith('水平对齐'));
      align.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 400));
      out.popoverCount = document.querySelectorAll('.popover').length;
      out.paletteGone = document.querySelectorAll('.palette-swatch').length === 0;
      out.items = [...document.querySelectorAll('.popover-item')].map(e => e.textContent);
      [...document.querySelectorAll('.popover-item')].find(e => e.textContent.includes('居中'))?.click();
      await new Promise(r => setTimeout(r, 500));
      out.halign = window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet().getRange(0, 0).getHorizontalAlignment?.();
      return out;
    })()""")
    check(r["swatches"] >= 20, f"悬停字体颜色直接弹出色板: {r['swatches']} 色")
    check(bool(r["paletteClosed"]), "Esc 收起色板")
    check(r.get("popoverCount") == 1 and bool(r.get("paletteGone")), f"同时只有一个弹层: count={r.get('popoverCount')} paletteGone={r.get('paletteGone')}")
    check(r["items"] == ["左对齐", "居中", "右对齐"], f"悬停对齐按钮弹出三项: {r['items']}")
    check(r["halign"] == "center", f"对齐菜单点击生效: {r['halign']}")

    # 15.14 三行布局 / 多选输入回车填充 / 美化切换 / 背景色“无” / 公式栏展开
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const out = {};
      out.rows = {
        titlebar: !!document.querySelector('.titlebar'),
        actionbar: !!document.querySelector('.actionbar'),
        formulabar: !!document.querySelector('.formulabar'),
      };
      const sheet = S.api.getActiveWorkbook().getActiveSheet();
      // 多选输入 888 回车填充（输入会被重定向到公式栏）
      sheet.setActiveRange(sheet.getRange(1, 0, 3, 1));
      await new Promise(r => setTimeout(r, 400));
      out.redirect = typeof document.querySelector('.fb-formula-input')?.focus === 'function';
      return out;
    })()""")
    check(all(r["rows"].values()), f"三行布局: {r['rows']}")
    # 真实按键：选区后输入 888，回车填满
    send("Input.dispatchKeyEvent", {"type": "keyDown", "text": "8", "unmodifiedText": "8", "key": "8", "code": "Digit8", "windowsVirtualKeyCode": 56})
    send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "8", "code": "Digit8", "windowsVirtualKeyCode": 56})
    send("Input.dispatchKeyEvent", {"type": "keyDown", "text": "8", "unmodifiedText": "8", "key": "8", "code": "Digit8", "windowsVirtualKeyCode": 56})
    send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "8", "code": "Digit8", "windowsVirtualKeyCode": 56})
    send("Input.dispatchKeyEvent", {"type": "keyDown", "text": "8", "unmodifiedText": "8", "key": "8", "code": "Digit8", "windowsVirtualKeyCode": 56})
    send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "8", "code": "Digit8", "windowsVirtualKeyCode": 56})
    time.sleep(0.4)
    check(evalexpr("document.querySelector('.fb-formula-input')?.value") == "888", "多选后输入被重定向到公式栏")
    send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13})
    send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13})
    time.sleep(0.8)
    r = evalexpr("[1,2,3].map(r=>window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet().getRange(r,0).getDisplayValue())")
    # 1.5 修复后：普通回车只提交活动单元格（选区左上角），不再把整段文本填满选区
    check(r[0] == "888" and r[1] != "888" and r[2] != "888", f"回车只提交活动单元格（不再填满选区）: {r}")
    # 填满整个选区改用 ⌘Enter
    evalexpr("(()=>{const s=window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet(); s.setActiveRange(s.getRange(1,0,3,1)); return true;})()")
    time.sleep(0.4)
    for _ in range(3):
        send("Input.dispatchKeyEvent", {"type": "keyDown", "text": "8", "unmodifiedText": "8", "key": "8", "code": "Digit8", "windowsVirtualKeyCode": 56})
        send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "8", "code": "Digit8", "windowsVirtualKeyCode": 56})
    time.sleep(0.4)
    send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Enter", "code": "Enter", "modifiers": 4, "windowsVirtualKeyCode": 13})
    send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Enter", "code": "Enter", "modifiers": 4, "windowsVirtualKeyCode": 13})
    time.sleep(0.8)
    r2 = evalexpr("[1,2,3].map(r=>window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet().getRange(r,0).getDisplayValue())")
    check(r2 == ["888", "888", "888"], f"⌘Enter 填满整个选区: {r2}")

    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const out = {};
      const sheet = S.api.getActiveWorkbook().getActiveSheet();
      // 美化表头 → 再点还原
      sheet.setActiveRange(sheet.getRange(0, 0, 4, 3));
      await new Promise(r => setTimeout(r, 300));
      const btn = () => [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').startsWith('一键美化表头'));
      btn().click(); await new Promise(r => setTimeout(r, 600));
      out.beautifyOn = sheet.getRange(0, 0).getCellStyle()?.background?.rgb;
      btn().click(); await new Promise(r => setTimeout(r, 600));
      out.beautifyOff = sheet.getRange(0, 0).getCellStyle()?.background?.rgb ?? null;
      // 背景色“无”
      sheet.getRange(0, 0).setBackgroundColor('#ff0000');
      sheet.setActiveRange(sheet.getRange(0, 0));
      await new Promise(r => setTimeout(r, 300));
      const bgBtn = document.querySelectorAll('.formatbar .fb-color')[1];
      bgBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 350));
      out.swatches = document.querySelectorAll('.palette-swatch').length;
      [...document.querySelectorAll('.palette-swatch')].find(el => el.textContent === '无')?.click();
      await new Promise(r => setTimeout(r, 500));
      out.bgNone = sheet.getRange(0, 0).getCellStyle()?.background?.rgb ?? null;
      // 公式栏展开
      const expand = document.querySelector('.fb-expand');
      const before = document.querySelector('.fb-formula-input').getBoundingClientRect().height;
      expand?.click(); await new Promise(r => setTimeout(r, 400));
      const after = document.querySelector('.fb-formula-input').getBoundingClientRect().height;
      out.expanded = after > before;
      expand?.click(); await new Promise(r => setTimeout(r, 300));
      out.collapsed = Math.round(document.querySelector('.fb-formula-input').getBoundingClientRect().height) === Math.round(before);
      return out;
    })()""")
    check(str(r["beautifyOn"]).upper().endswith("1F2937"), f"美化表头生效: {r['beautifyOn']}")
    check(r["beautifyOff"] is None, f"再点还原表头: {r['beautifyOff']}")
    check(r["swatches"] == 25 and r["bgNone"] is None, f"背景色“无”生效: {r['swatches']} / {r['bgNone']}")
    check(bool(r["expanded"]) and bool(r["collapsed"]), f"公式栏展开/收起: {r['expanded']}/{r['collapsed']}")

    # 15.15 冻结到当前列/行列 + 数据分组（持久分组，可折叠/展开/删除）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const out = {};
      const sheet = S.api.getActiveWorkbook().getActiveSheet();
      const openFreeze = () => {
        const b = [...document.querySelectorAll('.formatbar button[title]')].find(x => x.getAttribute('title').startsWith('冻结'));
        b.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      };
      const item = (t) => [...document.querySelectorAll('.popover-item')].find(e => e.textContent.includes(t));
      sheet.setActiveRange(sheet.getRange(2, 2));
      await new Promise(r => setTimeout(r, 300));
      openFreeze(); await new Promise(r => setTimeout(r, 350));
      out.freezeItems = [...document.querySelectorAll('.popover-item')].map(e => e.textContent);
      item('当前列')?.click(); await new Promise(r => setTimeout(r, 500));
      out.col = sheet.getFrozenColumnRange?.();
      openFreeze(); await new Promise(r => setTimeout(r, 300));
      item('当前行和列')?.click(); await new Promise(r => setTimeout(r, 500));
      out.rows = sheet.getFrozenRowRange?.();
      out.cols = sheet.getFrozenColumnRange?.();
      // 建立行分组并折叠
      sheet.setActiveRange(sheet.getRange(1, 0, 3, 1));
      await new Promise(r => setTimeout(r, 300));
      const openGroup = () => {
        const b = [...document.querySelectorAll('.formatbar button[title]')].find(x => x.getAttribute('title').startsWith('分组'));
        b.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      };
      openGroup(); await new Promise(r => setTimeout(r, 350));
      [...document.querySelectorAll('.popover-item')].find(e => e.textContent.includes('新建行分组'))?.click();
      await new Promise(r => setTimeout(r, 700));
      const snap1 = await S.api.getActiveWorkbook().save();
      const sh1 = Array.isArray(snap1.sheets) ? snap1.sheets[0] : Object.values(snap1.sheets)[0];
      out.collapsedHidden = [1, 2, 3].map(r => sh1.rowData?.[r]?.hd === 1);
      // 菜单里能看到分组（已折叠）
      openGroup(); await new Promise(r => setTimeout(r, 350));
      out.menu1 = [...document.querySelectorAll('.popover-item')].map(e => e.textContent);
      [...document.querySelectorAll('.group-toggle')][0]?.click();
      await new Promise(r => setTimeout(r, 700));
      const snap2 = await S.api.getActiveWorkbook().save();
      const sh2 = Array.isArray(snap2.sheets) ? snap2.sheets[0] : Object.values(snap2.sheets)[0];
      out.expandedShown = [1, 2, 3].map(r => (sh2.rowData?.[r]?.hd === 1) === false);
      // 再折叠 → 删除分组
      openGroup(); await new Promise(r => setTimeout(r, 350));
      [...document.querySelectorAll('.group-toggle')][0]?.click();
      await new Promise(r => setTimeout(r, 600));
      openGroup(); await new Promise(r => setTimeout(r, 350));
      [...document.querySelectorAll('.group-del')][0]?.click();
      await new Promise(r => setTimeout(r, 700));
      openGroup(); await new Promise(r => setTimeout(r, 350));
      out.groupsAfterDelete = document.querySelectorAll('.group-toggle').length;
      return out;
    })()""")
    check(all(k in r["freezeItems"] for k in ["冻结到当前列", "冻结到当前行和列"]), f"冻结菜单新增项: {r['freezeItems']}")
    check(r.get("col") and r["col"]["endColumn"] == 1, f"冻结到当前列: {r.get('col')}")
    check(r.get("rows") and r["rows"]["endRow"] == 1 and r.get("cols") and r["cols"]["endColumn"] == 1, f"冻结到当前行列: {r.get('rows')} / {r.get('cols')}")
    check(r["collapsedHidden"] == [True, True, True], f"新建分组并折叠: {r['collapsedHidden']}")
    check(any("已折叠" in x for x in r["menu1"]), f"分组列表显示: {r['menu1']}")
    check(r["expandedShown"] == [True, True, True], f"分组展开恢复: {r['expandedShown']}")
    check(r.get("groupsAfterDelete") == 0, f"删除分组: {r.get('groupsAfterDelete')}")

    # 15.16 分组写入标准 xlsx outline（Excel/WPS 兼容）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const out = {};
      const sheet = S.api.getActiveWorkbook().getActiveSheet();
      sheet.setActiveRange(sheet.getRange(1, 0, 2, 1));
      await new Promise(r => setTimeout(r, 300));
      const b = [...document.querySelectorAll('.formatbar button[title]')].find(x => x.getAttribute('title').startsWith('分组'));
      b.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 350));
      [...document.querySelectorAll('.popover-item')].find(e => e.textContent.includes('新建行分组'))?.click();
      await new Promise(r => setTimeout(r, 600));
      const snap = await S.getSnapshot();
      out.groups = (snap.__groups || []).map(g => ({ kind: g.kind, start: g.start, count: g.count, collapsed: g.collapsed }));
      const conv = await import('/src/convert.ts');
      const buf = await conv.snapshotToXlsx(snap);
      const snap2 = await conv.xlsxToSnapshot(buf);
      out.roundtrip = (snap2.__groups || []).map(g => ({ kind: g.kind, start: g.start, count: g.count, collapsed: g.collapsed }));
      // 重新导入到界面：± 按钮应恢复
      await S.loadSnapshot(snap2, '分组重开.xlsx', null);
      await new Promise(r => setTimeout(r, 1500));
      out.buttons = [...document.querySelectorAll('.outline-btn')].map(b => b.textContent);
      return out;
    })()""")
    check(len(r["groups"]) >= 1 and r["groups"][-1]["kind"] == "row" and r["groups"][-1]["collapsed"], f"快照携带分组: {r['groups']}")
    check(len(r["roundtrip"]) >= 1 and r["roundtrip"][-1]["kind"] == "row" and r["roundtrip"][-1]["collapsed"], f"分组经 xlsx 往返保留: {r['roundtrip']}")
    check(r.get("buttons") == ["+"], f"重新打开后 ± 按钮恢复: {r.get('buttons')}")

    # 15.17 ± 覆盖层 / 描述统计新列与唯一命名 / 选区求和 pill / 汇总表单位与拆分
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const out = {};
      const sheet = S.api.getActiveWorkbook().getActiveSheet();
      sheet.setActiveRange(sheet.getRange(1, 0, 2, 1));
      await new Promise(r => setTimeout(r, 300));
      const gb = [...document.querySelectorAll('.formatbar button[title]')].find(x => x.getAttribute('title').startsWith('分组'));
      gb.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 350));
      [...document.querySelectorAll('.popover-item')].find(e => e.textContent.includes('新建行分组'))?.click();
      await new Promise(r => setTimeout(r, 700));
      out.plus = document.querySelector('.outline-btn')?.textContent;
      document.querySelector('.outline-btn')?.click();
      await new Promise(r => setTimeout(r, 700));
      out.minus = document.querySelector('.outline-btn')?.textContent;
      out.line = document.querySelectorAll('.outline-line').length;
      // 描述统计：缺失值 / 众数 / 唯一表名
      sheet.getRange(10, 0, 5, 2).setValues([['k', 'v'], ['a', 1], ['a', 2], ['', 3], ['b', 4]]);
      sheet.setActiveRange(sheet.getRange(10, 0, 5, 2));
      await new Promise(r => setTimeout(r, 400));
      const tools = () => [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').startsWith('数据工具'));
      const item = (t) => [...document.querySelectorAll('.popover-item')].find(e => e.textContent.includes(t));
      tools().dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 350));
      item('描述统计')?.click();
      await new Promise(r => setTimeout(r, 900));
      const st1 = S.api.getActiveWorkbook().getSheetByName('描述统计');
      out.statsHead = st1 ? st1.getRange(0, 0, 1, 12).getDisplayValues()[0] : null;
      sheet.setActiveRange(sheet.getRange(10, 0, 5, 2));
      await new Promise(r => setTimeout(r, 300));
      tools().dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 350));
      item('描述统计')?.click();
      await new Promise(r => setTimeout(r, 900));
      out.statsSecond = !!S.api.getActiveWorkbook().getSheetByName('描述统计_1');
      // 选区求和 pill
      sheet.setActiveRange(sheet.getRange(10, 1, 4, 1));
      await new Promise(r => setTimeout(r, 900));
      out.sumPill = document.querySelector('.footer-sum')?.textContent ?? null;
      // 汇总表：万元 + 1 位小数 + 双值拆分
      S.api.getActiveWorkbook().setActiveSheet(sheet);
      sheet.setActiveRange(sheet.getRange(0, 0, 5, 3));
      await new Promise(r => setTimeout(r, 400));
      const res = S.buildSummary({ rowFields: [0], colFields: [1], values: [
        { field: 2, agg: 'sum' }, { field: 2, agg: 'avg' }
      ], unit: 'wan', decimals: 1, split: true });
      out.splitSheets = res.sheets;
      out.unique = res.sheets.every((n, i, arr) => arr.indexOf(n) === i);
      const s1 = S.api.getActiveWorkbook().getSheetByName(res.sheets[0]);
      out.splitCell = s1?.getRange(1, 1).getDisplayValue();
      // 列类别 > 50 拒绝
      const big = [['r', 'c', 'v']];
      for (let i = 0; i < 60; i++) big.push(['x', 'c' + i, i]);
      const bigSheet = S.api.getActiveWorkbook().create('类别测试', 100, 5);
      bigSheet.getRange(0, 0, big.length, 3).setValues(big);
      S.api.getActiveWorkbook().setActiveSheet(bigSheet);
      bigSheet.setActiveRange(bigSheet.getRange(0, 0, big.length, 3));
      await new Promise(r => setTimeout(r, 400));
      try { S.buildSummary({ rowFields: [0], colFields: [1], valueField: 2, agg: 'sum' }); out.colLimit = 'no-error'; }
      catch (e) { out.colLimit = String(e); }
      return out;
    })()""")
    check(r.get("plus") == "+" and r.get("minus") == "−" and r.get("line") == 1, f"± 覆盖层: {r.get('plus')}/{r.get('minus')}/line={r.get('line')}")
    check(isinstance(r.get("statsHead"), list) and "缺失值" in r["statsHead"] and "众数" in r["statsHead"], f"描述统计新增列: {r.get('statsHead')}")
    check(bool(r.get("statsSecond")), "描述统计重名自动 _1")
    check(bool(r.get("sumPill")) and ("万元" in r["sumPill"] or "元" in r["sumPill"]) and "." in r["sumPill"], f"底部求和 pill: {r.get('sumPill')}")

    ru = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const out = {};
      const sheet = S.api.getActiveWorkbook().getActiveSheet();
      sheet.getRange(0, 3, 4, 1).setValues([[12345], [67890], [100000000], [1]]);
      sheet.setActiveRange(sheet.getRange(0, 3, 2, 1));
      await new Promise(r => setTimeout(r, 1000));
      out.wan = document.querySelector('.footer-sum')?.textContent ?? null;
      sheet.setActiveRange(sheet.getRange(2, 3, 2, 1));
      await new Promise(r => setTimeout(r, 1000));
      out.yi = document.querySelector('.footer-sum')?.textContent ?? null;
      return out;
    })()""")
    check("万元" in str(ru.get("wan")) and "8.02" in str(ru.get("wan")), f"底部求和万元: {ru.get('wan')}")
    check("亿元" in str(ru.get("yi")) and "1.00" in str(ru.get("yi")), f"底部求和亿元: {ru.get('yi')}")
    check(len(r.get("splitSheets") or []) == 2 and bool(r.get("unique")), f"多值拆分表: {r.get('splitSheets')}")
    check(r.get("colLimit") != "no-error" and "50" in str(r.get("colLimit")), f"列类别上限: {r.get('colLimit')}")

    # 15.18 列分组 ± 覆盖层
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const out = {};
      const sheet = S.api.getActiveWorkbook().getActiveSheet();
      sheet.setActiveRange(sheet.getRange(0, 1, 1, 2)); // B:C
      await new Promise(r => setTimeout(r, 300));
      const gb = [...document.querySelectorAll('.formatbar button[title]')].find(x => x.getAttribute('title').startsWith('分组'));
      gb.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 350));
      [...document.querySelectorAll('.popover-item')].find(e => e.textContent.includes('新建列分组'))?.click();
      await new Promise(r => setTimeout(r, 800));
      out.plus = document.querySelector('.col-outline-btn')?.textContent;
      out.line0 = document.querySelectorAll('.col-outline-line').length;
      document.querySelector('.col-outline-btn')?.click();
      await new Promise(r => setTimeout(r, 800));
      out.minus = document.querySelector('.col-outline-btn')?.textContent;
      out.line1 = document.querySelectorAll('.col-outline-line').length;
      return out;
    })()""")
    check(r.get("plus") == "+" and r.get("line0") == 0, f"列分组折叠 +: {r}")
    check(r.get("minus") == "−" and r.get("line1") == 1, f"列分组展开 − 与连线: {r}")

    # 15.19 关闭最后一个标签：命名稳定，不再 1/2 来回跳
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      window.confirm = () => true; // 测试环境跳过未保存确认
      const out = [];
      // 关到只剩一个标签
      for (let i = 0; i < 14; i++) {
        const close = document.querySelector('.doc-tab.active .doc-close') || document.querySelector('.doc-tab .doc-close');
        close?.click();
        await new Promise(r => setTimeout(r, 600));
        // 若只剩一个，继续关（会新建空白）
        out.push(document.querySelector('.doc-tab.active .doc-name')?.textContent ?? null);
        if (document.querySelectorAll('.doc-tab').length === 1) break;
      }
      // 连续关闭最后一个标签 3 次，名称应保持 工作簿1.xlsx
      for (let i = 0; i < 3; i++) {
        const close = document.querySelector('.doc-tab.active .doc-close');
        close?.click();
        await new Promise(r => setTimeout(r, 700));
      }
      out.push(document.querySelector('.doc-tab.active .doc-name')?.textContent ?? null);
      out.push(document.querySelectorAll('.doc-tab').length);
      return out;
    })()""")
    check(r[-1] == 1 and r[-2] == "工作簿1.xlsx", f"关闭最后一个标签名称稳定: {r[-3:]}")

    r2 = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('计数测试', 20, 5);
      t.getRange(0, 0, 5, 2).setValues([['名称', '数量'], ['a', 1], ['b', 2], ['c', 3], ['d', 4]]);
      wb.setActiveSheet(t);
      await new Promise(r => setTimeout(r, 300));
      t.setActiveRange(t.getRange(0, 0, 5, 2));
      await new Promise(r => setTimeout(r, 700));
      const res = S.buildSummary({ rowFields: [0], values: [{ field: 1, agg: 'count' }], decimals: 0 });
      await new Promise(r => setTimeout(r, 800));
      const sum = wb.getSheetByName(res.sheetName);
      return {
        head: sum.getRange(0, 0, 1, 2).getDisplayValues()[0],
        colWidth: sum.getColumnWidth ? sum.getColumnWidth(1) : null,
        rowCount: sum.getRange(1, 1).getDisplayValue(),
      };
    })()""")
    check(str(r2.get("head")[1]) == "数量", f"计数表头显示字段名: {r2.get('head')}")
    check(isinstance(r2.get("colWidth"), (int, float)) and r2["colWidth"] >= 90, f"汇总表列宽自适应: {r2.get('colWidth')}")

    # 15.20 字段云菜单：点字段选角色/聚合
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.getActiveSheet();
      t.getRange(0, 0, 3, 2).setValues([['名称', '金额'], ['a', 1], ['b', 2]]);
      t.setActiveRange(t.getRange(0, 0, 3, 2));
      await new Promise(r => setTimeout(r, 400));
      [...document.querySelectorAll('.actionbar button[title]')].find(b => b.getAttribute('title').includes('汇总表'))?.click();
      await new Promise(r => setTimeout(r, 600));
      const chips = [...document.querySelectorAll('.field-chip-btn')];
      const target = chips.find(c => !c.classList.contains('num')) || chips[0];
      target.click();
      await new Promise(r => setTimeout(r, 350));
      const menuItems = [...document.querySelectorAll('.field-menu-btn')].map(e => e.textContent);
      [...document.querySelectorAll('.field-menu-btn')].find(e => e.textContent === '平均')?.click();
      await new Promise(r => setTimeout(r, 350));
      const badges = [...document.querySelectorAll('.chip-badges')].map(e => e.textContent);
      [...document.querySelectorAll('.modal button')].find(b => b.textContent === '取消')?.click();
      return { menuItems, badges };
    })()""")
    check(any("行字段" in x for x in r["menuItems"]) and any("求和" in x for x in r["menuItems"]), f"字段菜单项: {r['menuItems']}")
    check(any("平均" in str(b) for b in r["badges"]), f"字段菜单设平均值: {r['badges']}")

    # 15.21 已选字段顺序可调（行字段上移）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.getActiveSheet();
      t.getRange(0, 0, 3, 3).setValues([['名称', '城市', '金额'], ['a', '北京', 1], ['b', '上海', 2]]);
      t.setActiveRange(t.getRange(0, 0, 3, 3));
      await new Promise(r => setTimeout(r, 400));
      [...document.querySelectorAll('.actionbar button[title]')].find(b => b.getAttribute('title').includes('汇总表'))?.click();
      await new Promise(r => setTimeout(r, 500));
      const pick = async (idx, item) => {
        document.querySelectorAll('.field-chip-btn')[idx].click();
        await new Promise(r => setTimeout(r, 250));
        [...document.querySelectorAll('.field-menu-btn')].find(e => e.textContent === item)?.click();
        await new Promise(r => setTimeout(r, 250));
      };
      await pick(0, '行字段');
      await pick(1, '行字段');
      const before = document.querySelector('.pv-row .assign-tag')?.textContent;
      document.querySelectorAll('.pv-row .tag-move')[2]?.click(); // 第二个字段的上移
      await new Promise(r => setTimeout(r, 300));
      const after = [...document.querySelectorAll('.pv-row .assign-tag')].map(t => t.textContent);
      [...document.querySelectorAll('.modal button')].find(b => b.textContent === '取消')?.click();
      return { before, after };
    })()""")
    check(r and r.get("before") and r["before"].startswith("名称"), f"行字段初始顺序: {r.get('before')}")
    check(r and r.get("after") and r["after"][0].startswith("城市"), f"行字段上移后顺序: {r.get('after')}")

    # 15.22 类型识别：纯整数编号=文本，带千分位/小数的金额=数值
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('类型测试', 12, 5);
      t.getRange(0, 0, 4, 3).setValues([
        ['account_period', 'sum_amount', 'real_num'],
        ['202601', '2,188,827.85', 100],
        ['202602', '3,603,297.10', 200],
        ['202603', '5,762,667.58', 300],
      ]);
      wb.setActiveSheet(t);
      t.setActiveRange(t.getRange(0, 0, 4, 3));
      await new Promise(r => setTimeout(r, 500));
      [...document.querySelectorAll('.actionbar button[title]')].find(b => b.getAttribute('title').includes('汇总表'))?.click();
      await new Promise(r => setTimeout(r, 700));
      const out = [...document.querySelectorAll('.field-chip-btn')].map(el => ({ name: el.textContent, num: el.classList.contains('num') }));
      [...document.querySelectorAll('.modal button')].find(b => b.textContent === '取消')?.click();
      return out;
    })()""")
    checks = {x["name"]: x["num"] for x in r}
    check(checks.get("account_period") is False, f"整数编号识别为文本: {checks}")
    check(checks.get("sum_amount") is True, f"千分位金额识别为数值: {checks}")
    check(checks.get("real_num") is True, f"数字单元格识别为数值: {checks}")

    # 15.23 字段菜单：悬停自动弹出、不因移开字段而消失、点选项应用
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('悬停菜单测试', 10, 3);
      t.getRange(0, 0, 3, 2).setValues([['名称', '金额'], ['a', 1], ['b', 2]]);
      wb.setActiveSheet(t);
      t.setActiveRange(t.getRange(0, 0, 3, 2));
      await new Promise(r => setTimeout(r, 400));
      [...document.querySelectorAll('.actionbar button[title]')].find(b => b.getAttribute('title').includes('汇总表'))?.click();
      await new Promise(r => setTimeout(r, 600));
      const chip = document.querySelector('.field-chip-btn');
      chip.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 350));
      const hoverMenu = !!document.querySelector('.popover');
      chip.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 300));
      const stayed = !!document.querySelector('.popover');
      [...document.querySelectorAll('.modal button')].find(b => b.textContent === '取消')?.click();
      return { hoverMenu, stayed };
    })()""")
    check(r.get("hoverMenu"), "悬停字段自动弹出菜单")
    check(r.get("stayed"), "鼠标移开字段菜单保持，移入菜单后再收起")

    # 15.24 汇总表列宽：金额列不被 #### 截断，备注不影响第一列宽度
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('列宽测试', 12, 4);
      t.getRange(0, 0, 4, 2).setValues([
        ['account_period', 'sum_amount'],
        ['202601', 11211855.87],
        ['202602', 2188827.85],
        ['202603', 5762667.58],
      ]);
      wb.setActiveSheet(t);
      t.setActiveRange(t.getRange(0, 0, 4, 2));
      await new Promise(r => setTimeout(r, 400));
      const res = S.buildSummary({ rowFields: [0], valueField: 1, agg: 'sum', decimals: 2 });
      await new Promise(r => setTimeout(r, 900));
      const sum = wb.getSheetByName(res.sheetName);
      return {
        w0: sum.getColumnWidth ? sum.getColumnWidth(0) : null,
        w1: sum.getColumnWidth ? sum.getColumnWidth(1) : null,
        b2: String(sum.getRange(1, 1).getDisplayValue()),
        note: String(sum.getRange(6, 0).getDisplayValue()),
      };
    })()""")
    check(isinstance(r.get("w1"), (int, float)) and r["w1"] >= 120, f"金额列宽足够: {r.get('w1')}")
    check("###" not in str(r.get("b2")), f"金额不显示 ####: {r.get('b2')}")
    check(isinstance(r.get("w0"), (int, float)) and r["w0"] < 220, f"备注不影响第一列宽度: {r.get('w0')}")

    # 15.25 右下角悬浮方向球：小球展开、靠边加快、移出缩回、到边界停
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('方向球测试', 260, 6);
      const rows = []; for (let i = 0; i < 220; i++) rows.push([i, 'r' + i]);
      t.getRange(0, 0, 220, 2).setValues(rows);
      wb.setActiveSheet(t);
      await new Promise(r => setTimeout(r, 500));
      const out = {};
      const small = document.querySelector('.nav-ball:not(.big)');
      out.small = !!small;
      const sr = small.getBoundingClientRect();
      small.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 350));
      let big = document.querySelector('.nav-ball.big');
      out.opened = !!big;
      if (!big) return out;
      const br0 = big.getBoundingClientRect();
      out.centerDelta = Math.max(Math.abs((sr.x + sr.width / 2) - (br0.x + br0.width / 2)), Math.abs((sr.y + sr.height / 2) - (br0.y + br0.height / 2)));
      out.trisHidden = document.querySelectorAll('.nav-tri').length === 0;
      let rct = big.getBoundingClientRect();
      let cx = rct.left + rct.width / 2, cy = rct.top + rct.height / 2;
      big.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: cx, clientY: cy + rct.height * 0.42 }));
      await new Promise(r => setTimeout(r, 900));
      out.moved = t.getScrollState().sheetViewStartRow;
      big.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
      await new Promise(r => setTimeout(r, 400));
      out.collapsed = !!document.querySelector('.nav-ball:not(.big)');
      const frozen = t.getScrollState().sheetViewStartRow;
      await new Promise(r => setTimeout(r, 500));
      out.stopped = t.getScrollState().sheetViewStartRow === frozen;
      // 再展开，斜向拉到右下边缘，到已用区域底部
      document.querySelector('.nav-ball')?.click();
      await new Promise(r => setTimeout(r, 300));
      big = document.querySelector('.nav-ball.big');
      rct = big.getBoundingClientRect(); cx = rct.left + rct.width / 2; cy = rct.top + rct.height / 2;
      big.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: cx + rct.width * 0.4, clientY: cy + rct.height * 0.4 }));
      await new Promise(r => setTimeout(r, 4200));
      out.end = t.getScrollState();
      out.bounds = { lastRow: t.getLastRow(), lastCol: t.getLastColumn() };
      big.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
      return out;
    })()""")
    check(r.get("small") and r.get("opened"), "悬停自动展开大球")
    check(isinstance(r.get("centerDelta"), (int, float)) and r["centerDelta"] < 1, f"展开中心不漂移: {r.get('centerDelta')}")
    check(r.get("trisHidden"), "展开后三角键隐藏")
    check(isinstance(r.get("moved"), (int, float)) and r["moved"] > 0, f"边缘方向快速滚动: {r.get('moved')}")
    check(r.get("collapsed"), "鼠标移出后缩回小球")
    check(r.get("stopped"), "移出后停止滚动")
    check(r.get("end", {}).get("sheetViewStartRow") == r.get("bounds", {}).get("lastRow"), f"滚动到已用区域底部: {r.get('end')} / {r.get('bounds')}")

    # 15.26 工作表管理：批量隐藏 / 取消隐藏 / 删除
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const wb = S.api.getActiveWorkbook();
      wb.insertSheet('管理A'); wb.insertSheet('管理B');
      await new Promise(r => setTimeout(r, 500));
      [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').startsWith('管理工作表'))?.click();
      await new Promise(r => setTimeout(r, 600));
      const out = { names: [...document.querySelectorAll('.sheet-mgr-row')].map(r => r.querySelector('.sheet-mgr-name')?.textContent) };
      const pick = () => [...document.querySelectorAll('.sheet-mgr-row')].forEach(row => {
        const n = row.querySelector('.sheet-mgr-name')?.textContent;
        if (n === '管理A' || n === '管理B') row.querySelector('input')?.click();
      });
      pick();
      [...document.querySelectorAll('.sheet-mgr-actions button')].find(b => b.textContent === '隐藏选中')?.click();
      await new Promise(r => setTimeout(r, 800));
      out.hidden = [wb.getSheetByName('管理A')?.getHiddenState?.(), wb.getSheetByName('管理B')?.getHiddenState?.()];
      out.tags = [...document.querySelectorAll('.sheet-mgr-tag')].map(e => e.textContent);
      const snap = await S.getSnapshot();
      out.snapHidden = Object.values(snap.sheets).filter(s => Number(s.hidden) === 1).map(s => s.name);
      pick();
      [...document.querySelectorAll('.sheet-mgr-actions button')].find(b => b.textContent === '取消隐藏')?.click();
      await new Promise(r => setTimeout(r, 800));
      out.shown = [wb.getSheetByName('管理A')?.getHiddenState?.(), wb.getSheetByName('管理B')?.getHiddenState?.()];
      pick();
      const origConfirm = window.confirm;
      let confirmAsked = 0;
      window.confirm = () => { confirmAsked++; return true; };
      [...document.querySelectorAll('.sheet-mgr-actions button')].find(b => b.textContent === '删除选中')?.click();
      await new Promise(r => setTimeout(r, 800));
      window.confirm = origConfirm;
      out.confirmAsked = confirmAsked;
      out.sheets = wb.getSheets().map(s => s.getSheetName());
      document.querySelector('.popover') && document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      return out;
    })()""")
    check("管理A" in (r.get("names") or []) and "管理B" in (r.get("names") or []), f"工作表列表: {r.get('names')}")
    check(r.get("hidden") == [1, 1], f"批量隐藏: {r.get('hidden')}")
    check("隐藏" in (r.get("tags") or []), f"隐藏标记: {r.get('tags')}")
    check(set(r.get("snapHidden") or []) >= {"管理A", "管理B"}, f"隐藏状态写入快照: {r.get('snapHidden')}")
    check(r.get("shown") == [0, 0], f"批量取消隐藏: {r.get('shown')}")
    check(r.get("confirmAsked") == 1, f"批量删除确认弹窗: {r.get('confirmAsked')}")
    check("管理A" not in (r.get("sheets") or []) and "管理B" not in (r.get("sheets") or []), f"批量删除: {r.get('sheets')}")

    # 15.27 工作表弹层内部滚动：列表可滚、弹层不消失、页面不跟着滚
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const wb = S.api.getActiveWorkbook();
      for (let i = 0; i < 14; i++) wb.insertSheet('滚动测试' + i);
      await new Promise(r => setTimeout(r, 700));
      [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').startsWith('管理工作表'))?.click();
      await new Promise(r => setTimeout(r, 600));
      const list = document.querySelector('.sheet-mgr-list');
      const rect = list?.getBoundingClientRect();
      return { open: !!document.querySelector('.sheet-mgr-row'), rows: document.querySelectorAll('.sheet-mgr-row').length,
               x: rect ? rect.x + rect.width / 2 : 0, y: rect ? rect.y + 40 : 0, h: list?.clientHeight, sh: list?.scrollHeight };
    })()""")
    check(r.get("open") and r.get("sh", 0) > r.get("h", 0), f"工作表列表可溢出: {r.get('rows')} 行 / {r.get('sh')}>{r.get('h')}")
    send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": r["x"], "y": r["y"], "deltaX": 0, "deltaY": 200})
    time.sleep(0.7)
    r2 = evalexpr("""(() => {
      const list = document.querySelector('.sheet-mgr-list');
      return { open: !!document.querySelector('.sheet-mgr-row'), top: list?.scrollTop ?? 0, win: window.scrollY };
    })()""")
    check(r2.get("top", 0) > 0, f"列表内部滚动: {r2.get('top')}")
    check(r2.get("open"), "滚动时工作表弹层不消失")
    check(r2.get("win") == 0, f"滚动不穿透页面: {r2.get('win')}")

    # 15.28 一键目录 + 首/末工作表按钮
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const wb = S.api.getActiveWorkbook();
      wb.insertSheet('目录测试A'); wb.insertSheet('目录测试B');
      await new Promise(r => setTimeout(r, 600));
      [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').startsWith('一键生成目录'))?.click();
      await new Promise(r => setTimeout(r, 1200));
      const toc = wb.getActiveSheet();
      const out = { name: toc.getSheetName(), grid: toc.getRange(0, 0, Math.max(toc.getLastRow() + 1, 5), 6).getDisplayValues(), formula: toc.getRange(1, 2).getFormula?.(), firstSheet: wb.getSheets()[0]?.getSheetName(), frozen: [toc.getFrozenRowRange?.(), toc.getFrozenColumnRange?.()] };
      const snap = await S.getSnapshot();
      const conv = await import('/src/convert.ts');
      const back = await conv.xlsxToSnapshot(await conv.snapshotToXlsx(snap));
      out.xlsxToc = back.__toc ? Object.keys(back.__toc.rows || {}).length : 0;
      // 点链接列跳转
      const targetName = String(out.grid[1][1]);
      toc.setActiveRange(toc.getRange(1, 2));
      await new Promise(r => setTimeout(r, 300));
      document.querySelector('.univer-container canvas').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await new Promise(r => setTimeout(r, 500));
      out.jumped = wb.getActiveSheet().getSheetName();
      out.targetName = targetName;
      // 首/末按钮
      document.querySelector('.edge-nav-btn[title="跳到第一个工作表"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      out.first = wb.getActiveSheet().getSheetName();
      document.querySelector('.edge-nav-btn[title="跳到最后一个工作表"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      out.last = wb.getActiveSheet().getSheetName();
      out.firstSheet = wb.getSheets()[0].getSheetName();
      out.lastSheet = wb.getSheets().slice(-1)[0].getSheetName();
      return out;
    })()""")
    check(r.get("name") == "目录" and r["grid"][0] == ["序号", "工作表", "链接", "状态", "数据行数", "数据列"], f"目录表头: {r.get('grid', [None])[0]}")
    check(r.get("firstSheet") == "目录", f"目录排在最前: {r.get('firstSheet')}")
    fr = r.get("frozen") or [{}, {}]
    check(fr[0].get("startRow", -1) >= 0 and fr[1].get("startColumn", -1) < 0, f"目录仅冻结首行: {fr}")
    check(r["grid"][1][2] == "打开" and r.get("xlsxToc", 0) >= 1, f"目录真实超链接写入 xlsx: 文本={r['grid'][1][2]} 映射={r.get('xlsxToc')}")
    check(any(x[1] == "目录测试A" for x in r.get("grid") or []), f"目录列出工作表: {[x[1] for x in (r.get('grid') or [])]}")
    check(r.get("jumped") == r.get("targetName"), f"点击链接跳转: {r.get('jumped')} / {r.get('targetName')}")
    check(r.get("first") == r.get("firstSheet"), f"首工作表按钮: {r.get('first')} / {r.get('firstSheet')}")
    check(r.get("last") == r.get("lastSheet"), f"末工作表按钮: {r.get('last')} / {r.get('lastSheet')}")

    # 15.29 小球四角三角键 + 右侧居中首/末表按钮
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const wb = S.api.getActiveWorkbook();
      wb.insertSheet('末尾表');
      const s = wb.create('三角测试', 100, 50);
      const rows = []; for (let i = 0; i < 80; i++) { const rr = []; for (let c = 0; c < 40; c++) rr.push(i * 10 + c); rows.push(rr); }
      s.getRange(0, 0, 80, 40).setValues(rows);
      await new Promise(r => setTimeout(r, 500));
      wb.setActiveSheet(s);
      await new Promise(r => setTimeout(r, 300));
      s.scrollToCell(30, 5, 0);
      await new Promise(r => setTimeout(r, 400));
      const out = { tris: document.querySelectorAll('.nav-tri').length, edges: document.querySelectorAll('.edge-nav-btn').length };
      document.querySelector('.nav-tri.up')?.click(); await new Promise(r => setTimeout(r, 450));
      out.up = s.getScrollState().sheetViewStartRow;
      document.querySelector('.nav-tri.down')?.click(); await new Promise(r => setTimeout(r, 550));
      out.down = s.getScrollState().sheetViewStartRow;
      document.querySelector('.nav-tri.left')?.click(); await new Promise(r => setTimeout(r, 450));
      out.left = s.getScrollState().sheetViewStartColumn;
      document.querySelector('.nav-tri.right')?.click(); await new Promise(r => setTimeout(r, 450));
      out.right = s.getScrollState().sheetViewStartColumn;
      out.firstExpected = wb.getSheets()[0]?.getSheetName();
      out.lastExpected = wb.getSheets().slice(-1)[0]?.getSheetName();
      document.querySelector('.edge-nav-btn[title="跳到最后一个工作表"]')?.click(); await new Promise(r => setTimeout(r, 400));
      out.lastSheet = wb.getActiveSheet().getSheetName();
      document.querySelector('.edge-nav-btn[title="跳到第一个工作表"]')?.click(); await new Promise(r => setTimeout(r, 400));
      out.firstSheet = wb.getActiveSheet().getSheetName();
      out.secondSheet = wb.getSheets()[1]?.getSheetName();
      document.querySelector('.edge-nav-btn[title="后一个工作表"]')?.click(); await new Promise(r => setTimeout(r, 400));
      out.nextSheet = wb.getActiveSheet().getSheetName();
      document.querySelector('.edge-nav-btn[title="前一个工作表"]')?.click(); await new Promise(r => setTimeout(r, 400));
      out.prevSheet = wb.getActiveSheet().getSheetName();
      return out;
    })()""")
    check(r.get("tris") == 4 and r.get("edges") == 4, f"三角键/右侧按钮数量: {r.get('tris')} / {r.get('edges')}")
    check(r.get("up") == 0, f"三角▲跳到顶部: {r.get('up')}")
    check(isinstance(r.get("down"), (int, float)) and r["down"] >= 70, f"三角▼跳到底部: {r.get('down')}")
    check(r.get("left") == 0 and isinstance(r.get("right"), (int, float)) and r["right"] >= 20, f"三角◀▶跳到左右边缘: {r.get('left')} / {r.get('right')}")
    check(r.get("lastSheet") == r.get("lastExpected") and r.get("firstSheet") == r.get("firstExpected"), f"首末表按钮: {r.get('firstSheet')} / {r.get('lastSheet')} (期望 {r.get('firstExpected')} / {r.get('lastExpected')})")
    check(r.get("nextSheet") == r.get("secondSheet") and r.get("prevSheet") == r.get("firstExpected"), f"前后表按钮: {r.get('prevSheet')} / {r.get('nextSheet')} (期望 {r.get('firstExpected')} / {r.get('secondSheet')})")

    # 15.30 状态栏求和：公式单元格按显示值参与求和
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const wb = S.api.getActiveWorkbook(); const s = wb.create('公式求和测试', 20, 4);
      s.getRange(0, 0, 3, 1).setFormulas([['=1+1'], ['=2+3'], ['=10*2']]);
      await new Promise(r2 => setTimeout(r2, 900));
      s.setActiveRange(s.getRange(0, 0, 3, 1));
      await new Promise(r2 => setTimeout(r2, 1400));
      const multi = document.querySelector('.footer-sum')?.textContent ?? null;
      // 单格选区：原生统计不渲染，胶囊应仍在底栏内部
      s.setActiveRange(s.getRange(1, 0));
      await new Promise(r2 => setTimeout(r2, 1600));
      const pill = document.querySelector('.footer-sum');
      const pr = pill?.getBoundingClientRect(); const fr = document.querySelector('.univer-container footer')?.getBoundingClientRect();
      return { display: s.getRange(0, 0, 3, 1).getDisplayValues().map(rr => rr[0]), multi, single: pill?.textContent ?? null,
               inside: pr && fr ? pr.top >= fr.top - 2 && pr.bottom <= fr.bottom + 2 : false };
    })()""")
    check(r.get("display") == ["2", "5", "20"], f"公式显示值: {r.get('display')}")
    check("27.00" in str(r.get("multi")), f"公式选区求和: {r.get('multi')}")
    check(r.get("single") is None, f"单格不显示求和: {r.get('single')}")

    # 15.31 查找：内容/公式、查找全部、结果表与跳转、重名编号
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const wb = S.api.getActiveWorkbook();
      const s = wb.getActiveSheet();
      s.getRange(0, 0).setValue('SEARCHMARK-苹果');
      s.getRange(1, 1).setValue('另一处 SEARCHMARK');
      s.getRange(2, 2).setFormula('=SEARCHFORMULA(1+1)');
      await new Promise(r => setTimeout(r, 500));
      const openSearch = async () => {
        [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').startsWith('查找'))?.click();
        await new Promise(r => setTimeout(r, 350));
      };
      const setInput = async (v) => {
        const input = document.querySelector('.search-input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, v);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => setTimeout(r, 250));
      };
      const setSelect = async (v) => {
        const sel = document.querySelector('.search-opts select');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, v);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(r => setTimeout(r, 250));
      };
      const click = (txt) => [...document.querySelectorAll('.search-actions button')].find(b => b.textContent === txt)?.click();
      await openSearch();
      await setInput('SEARCHMARK');
      await setSelect('book');
      click('查找全部');
      await new Promise(r => setTimeout(r, 800));
      const out = { count: document.querySelector('.search-meta')?.textContent, items: document.querySelectorAll('.search-item').length, origin: wb.getActiveSheet().getSheetName() };
      click('生成结果表');
      await new Promise(r => setTimeout(r, 1000));
      const result = wb.getActiveSheet();
      out.sheet = result.getSheetName();
      out.grid = result.getRange(0, 0, 3, 5).getDisplayValues();
      out.frozen = [result.getFrozenRowRange?.(), result.getFrozenColumnRange?.()];
      const snapR = await S.getSnapshot();
      const convR = await import('/src/convert.ts');
      const backR = await convR.xlsxToSnapshot(await convR.snapshotToXlsx(snapR));
      out.xlsxSearch = backR.__searchLinks ? Object.keys(backR.__searchLinks.rows || {}).length : 0;
      // 点击底栏（sheet 标签区域）不应触发链接跳转
      result.setActiveRange(result.getRange(2, 4));
      await new Promise(r => setTimeout(r, 300));
      document.querySelector('.univer-container footer').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await new Promise(r => setTimeout(r, 450));
      out.tabActive = wb.getActiveSheet().getSheetName();
      // 跳转：点第 2 行“打开”
      result.setActiveRange(result.getRange(2, 4));
      await new Promise(r => setTimeout(r, 250));
      document.querySelector('.univer-container canvas').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await new Promise(r => setTimeout(r, 700));
      out.jumped = wb.getActiveSheet().getSheetName();
      out.jumpedAddr = wb.getActiveSheet().getSelection()?.getActiveRange?.()?.getA1Notation?.();
      // 再生成一次，验证 查找_1
      await openSearch();
      await setInput('SEARCHMARK');
      await setSelect('book');
      click('查找全部');
      await new Promise(r => setTimeout(r, 700));
      click('生成结果表');
      await new Promise(r => setTimeout(r, 1000));
      out.second = wb.getSheetByName('查找_1') ? '查找_1' : (wb.getActiveSheet().getSheetName());
      // 公式文本搜索
      await openSearch();
      await setInput('SEARCHFORMULA');
      const cb = document.querySelector('.search-opts input[type=checkbox]');
      cb.click();
      await new Promise(r => setTimeout(r, 250));
      click('查找全部');
      await new Promise(r => setTimeout(r, 700));
      out.formulaCount = document.querySelector('.search-meta')?.textContent;
      document.querySelector('.modal-actions button')?.click();
      return out;
    })()""")
    check("共" in str(r.get("count")) and r.get("items", 0) >= 2, f"查找全部结果: {r.get('count')} / {r.get('items')}")
    check(r.get("sheet") == "查找" and r["grid"][0] == ["工作簿", "工作表", "单元格", "内容", "打开"], f"查找结果表头: {r.get('sheet')} / {r.get('grid', [None])[0]}")
    check(r.get("tabActive") == "查找", f"点击结果表标签不误跳转: {r.get('tabActive')}")
    check(r.get("jumped") == r.get("origin") and r.get("jumpedAddr") == "B2", f"结果表跳转: {r.get('jumped')}!{r.get('jumpedAddr')} (期望 {r.get('origin')}!B2)")
    check(r.get("xlsxSearch", 0) >= 1, f"查找结果真实超链接写入 xlsx: {r.get('xlsxSearch')}")
    check(r.get("second") == "查找_1", f"查找结果重名编号: {r.get('second')}")
    fr2 = r.get("frozen") or [{}, {}]
    check(fr2[0].get("startRow", -1) >= 0 and fr2[1].get("startColumn", -1) < 0, f"查找结果仅冻结首行: {fr2}")
    check("共" in str(r.get("formulaCount")) , f"公式文本查找: {r.get('formulaCount')}")

    # 15.32 查找会话：上一个/下一个/取消浮标，定位留出上下文
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const wb = S.api.getActiveWorkbook(); const s = wb.create('查找导航测试', 60, 20);
      s.getRange(10, 4).setValue('NAVMARK A');
      s.getRange(20, 6).setValue('NAVMARK B');
      s.getRange(30, 8).setValue('NAVMARK C');
      await new Promise(r2 => setTimeout(r2, 400));
      [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').startsWith('查找'))?.click();
      await new Promise(r2 => setTimeout(r2, 400));
      const input = document.querySelector('.search-input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'NAVMARK');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r2 => setTimeout(r2, 300));
      [...document.querySelectorAll('.search-actions button')].find(b => b.textContent === '下一个')?.click();
      await new Promise(r2 => setTimeout(r2, 1200));
      const nav = document.querySelector('.search-nav');
      const out = { nav: !!nav, text: nav?.textContent, modal: !!document.querySelector('.search-modal') };
      out.scroll = s.getScrollState();
      out.sel = s.getSelection()?.getActiveRange?.()?.getA1Notation?.();
      [...nav.querySelectorAll('button')].find(b => b.textContent === '下一个')?.click();
      await new Promise(r2 => setTimeout(r2, 900));
      out.nextSel = s.getSelection()?.getActiveRange?.()?.getA1Notation?.();
      out.nextText = document.querySelector('.search-nav')?.textContent;
      [...nav.querySelectorAll('button')].find(b => b.textContent === '取消')?.click();
      await new Promise(r2 => setTimeout(r2, 500));
      out.cancelled = !document.querySelector('.search-nav');
      return out;
    })()""")
    check(r.get("nav") and not r.get("modal"), f"查找导航浮标: {r.get('text')}")
    check(r.get("sel") == "E11" and r["scroll"]["sheetViewStartRow"] == 7 and r["scroll"]["sheetViewStartColumn"] == 2, f"定位留出上下文: {r.get('sel')} / {r.get('scroll')}")
    check(r.get("nextSel") == "G21" and "2/3" in str(r.get("nextText")), f"下一个结果: {r.get('nextSel')} / {r.get('nextText')}")
    check(r.get("cancelled"), "取消退出查找")

    # 15.33 查找跳转：目标行被隐藏/折叠时先展开再定位
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const wb = S.api.getActiveWorkbook(); const s = wb.create('隐藏行查找', 80, 10);
      s.getRange(8, 0).setValue('HIDDENJUMP');
      await new Promise(r2 => setTimeout(r2, 400));
      s.hideRows(5, 6);
      await new Promise(r2 => setTimeout(r2, 400));
      [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').startsWith('查找'))?.click();
      await new Promise(r2 => setTimeout(r2, 400));
      const input = document.querySelector('.search-input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'HIDDENJUMP');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r2 => setTimeout(r2, 300));
      [...document.querySelectorAll('.search-actions button')].find(b => b.textContent === '下一个')?.click();
      await new Promise(r2 => setTimeout(r2, 1600));
      const snap = await S.getSnapshot();
      const sh = Object.values(snap.sheets).find((x) => x.name === '隐藏行查找');
      document.querySelector('.search-nav-cancel')?.click();
      return { sel: s.getSelection()?.getActiveRange?.()?.getA1Notation?.(), rowHidden: sh?.rowData?.[8]?.hd ?? 0, scroll: s.getScrollState() };
    })()""")
    check(r.get("sel") == "A9", f"隐藏行查找定位: {r.get('sel')}")
    check(r.get("rowHidden") == 0, f"隐藏行已展开: {r.get('rowHidden')}")
    check(r.get("scroll", {}).get("sheetViewStartRow") == 5, f"定位后留出上下文行: {r.get('scroll')}")

    # 15.34 极简模式 + 新增设置项（目录/查找/工作表/悬浮球/右侧按钮）
    r = evalexpr("""(async () => {
      const out = {};
      document.querySelector('.minimal-btn')?.click();
      await new Promise(r2 => setTimeout(r2, 400));
      out.minimal = {
        action: getComputedStyle(document.querySelector('.actionbar')).display,
        formula: getComputedStyle(document.querySelector('.formulabar')).display,
        ball: !!document.querySelector('.nav-ball'),
        edge: document.querySelectorAll('.edge-nav-btn').length,
        title: !!document.querySelector('.titlebar'),
      };
      document.querySelector('.minimal-btn')?.click();
      await new Promise(r2 => setTimeout(r2, 400));
      out.restored = {
        action: getComputedStyle(document.querySelector('.actionbar')).display,
        ball: !!document.querySelector('.nav-ball'),
      };
      document.querySelector('.settings-gear')?.click();
      await new Promise(r2 => setTimeout(r2, 500));
      const modal = document.querySelector('.settings-modal');
      modal?.querySelector('.settings-tab')?.click();
      await new Promise(r2 => setTimeout(r2, 300));
      const texts = [...modal.querySelectorAll('*')].map(e => e.textContent.trim());
      out.labels = ['一键生成目录', '查找（内容/公式）', '工作表管理（隐藏/删除）', '右下角滚动方向盘', '右侧上一张/下一张工作表']
        .filter(t => texts.includes(t));
      const toggle = (text) => {
        const el = [...modal.querySelectorAll('label, .feat-row, li, div')].find(e => e.textContent.trim() === text);
        el?.querySelector('input')?.click();
      };
      toggle('右下角滚动方向盘');
      toggle('右侧上一张/下一张工作表');
      await new Promise(r2 => setTimeout(r2, 400));
      [...modal.querySelectorAll('.settings-foot button')].find(b => b.textContent === '完成')?.click();
      await new Promise(r2 => setTimeout(r2, 500));
      out.hidden = { ball: !!document.querySelector('.nav-ball'), edge: document.querySelectorAll('.edge-nav-btn').length };
      return out;
    })()""")
    check(r.get("minimal", {}).get("action") == "none" and r["minimal"].get("formula") == "none", f"极简模式隐藏工具栏/公式栏: {r.get('minimal')}")
    check(not r.get("minimal", {}).get("ball") and r["minimal"].get("edge") == 0 and r["minimal"].get("title"), f"极简模式隐藏悬浮球/侧按钮: {r.get('minimal')}")
    check(r.get("restored", {}).get("action") != "none" and r.get("restored", {}).get("ball"), f"退出极简模式: {r.get('restored')}")
    check(len(r.get("labels") or []) == 5, f"设置包含新增功能项: {r.get('labels')}")
    check(not r.get("hidden", {}).get("ball") and r["hidden"].get("edge") == 0, f"设置可关闭悬浮球/右侧按钮: {r.get('hidden')}")

    # 15.35 日期提取：年 / 年月，右侧插入 / 最后一列，非日期提示
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; const wb = S.api.getActiveWorkbook(); const s = wb.create('日期提取测试', 50, 20);
      wb.setActiveSheet(s);
      s.getRange(0, 0, 4, 2).setValues([['日期', '原有列'], ['2026-01-15', 'a'], ['2026/02/20', 'b'], ['2026年3月5日', 'c']]);
      await new Promise(r2 => setTimeout(r2, 400));
      s.setActiveRange(s.getRange(0, 0, 4, 1));
      await new Promise(r2 => setTimeout(r2, 250));
      const btn = [...document.querySelectorAll('button[title]')].find(b => b.getAttribute('title').startsWith('日期提取'));
      btn?.click();
      await new Promise(r2 => setTimeout(r2, 350));
      const out = { items: [...document.querySelectorAll('.popover-item')].map(e => e.textContent) };
      const clickMenuItem = async (text) => {
        for (let attempt = 0; attempt < 4; attempt++) {
          const item = [...document.querySelectorAll('.popover-item')].find(e => e.textContent.includes(text));
          if (item) { item.click(); return true; }
          btn?.click();
          await new Promise(r2 => setTimeout(r2, 400));
        }
        return false;
      };
      out.first = await clickMenuItem('年（YYYY）· 右侧');
      await new Promise(r2 => setTimeout(r2, 700));
      out.grid = s.getRange(0, 0, 2, 3).getDisplayValues();
      const snapD = await S.getSnapshot();
      const shD = Object.values(snapD.sheets).find((x) => x.name === '日期提取测试');
      out.yearType = typeof shD?.cellData?.[1]?.[1]?.v;
      out.yearValue = shD?.cellData?.[1]?.[1]?.v;
      // 年月追加最后一列
      s.setActiveRange(s.getRange(0, 0, 4, 1));
      await new Promise(r2 => setTimeout(r2, 250));
      out.second = await clickMenuItem('年月（yyyyMM）· 最后一列');
      await new Promise(r2 => setTimeout(r2, 1200));
      out.last = s.getRange(0, 3, 2, 1).getDisplayValues();
      // 非日期提示
      s.getRange(0, 5, 3, 1).setValues([['备注'], ['abc'], ['2026-01-01']]);
      s.setActiveRange(s.getRange(0, 5, 3, 1));
      await new Promise(r2 => setTimeout(r2, 300));
      const beforeCols = s.getMaxColumns();
      btn?.click(); await new Promise(r2 => setTimeout(r2, 300));
      [...document.querySelectorAll('.popover-item')].find(e => e.textContent.includes('年（YYYY）· 右侧'))?.click();
      await new Promise(r2 => setTimeout(r2, 500));
      out.toast = document.querySelector('.toast')?.textContent ?? '';
      out.cols = s.getMaxColumns();
      out.beforeCols = beforeCols;
      return out;
    })()""")
    check(len(r.get("items") or []) == 4, f"日期提取选项: {r.get('items')}")
    items = r.get("items") or []
    check(all(x.startswith("年（YYYY）") for x in items[:2]) and all(x.startswith("年月") for x in items[2:]), f"日期选项按格式分组排序: {items}")
    check(r.get("grid") and r["grid"][0][:2] == ["日期", "日期（年）"], f"年份右侧新列表头: {r.get('grid')}")
    check(r.get("grid") and r["grid"][1][1] == "2026", f"年份提取值: {r.get('grid')}")
    check(r.get("yearType") == "number" and r.get("yearValue") == 2026, f"年份为数值类型: {r.get('yearType')} / {r.get('yearValue')}")
    check(r.get("last") and r["last"][0][0] == "日期（年月）" and r["last"][1][0] == "202601", f"年月追加最后一列: {r.get('last')}")
    check("不是有效日期" in str(r.get("toast")), f"非日期提示: {r.get('toast')}")

    # 16. 大文件全选（原生统计在 footer，此处验证加载与选区操作不卡死）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const t0 = performance.now();
      const buf = await fetch('/test-assets/big.xlsx').then(r => r.arrayBuffer());
      const snap = await S.xlsxToSnapshot(buf);
      await S.loadSnapshot(snap, 'big.xlsx', null);
      await new Promise(r => setTimeout(r, 800));
      const wb = S.api.getActiveWorkbook();
      const sheet = wb.getActiveSheet();
      sheet.setActiveRange(sheet.getDataRange());
      await new Promise(r => setTimeout(r, 800));
      const footer = document.querySelector('.univer-container footer')?.textContent || '';
      return { elapsed: Math.round(performance.now() - t0), footer: footer.slice(-80) };
    })()""")
    check(r and r["elapsed"] < 9000, f"大文件加载+全选流畅（{r and r['elapsed']}ms）")

    # 17. 拖拽打开：CDP 构造 DataTransfer drop 事件（csv 内容内联）
    r = evalexpr("""(async () => {
      const csv = '名字,分数\\n甲,90\\n乙,80';
      const dt = new DataTransfer();
      const file = new File([csv], '拖拽测试.csv', { type: 'text/csv' });
      dt.items.add(file);
      window.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true }));
      await new Promise(r => setTimeout(r, 200));
      const overlayShown = !!document.querySelector('.drop-overlay');
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true }));
      await new Promise(r => setTimeout(r, 800));
      const overlayGone = !document.querySelector('.drop-overlay');
      const wb = window.__SHEETPI__.api.getActiveWorkbook();
      const sheet = wb.getActiveSheet();
      const a1 = sheet.getRange('A1').getDisplayValue();
      const b3 = sheet.getRange('B3').getDisplayValue();
      const name = document.querySelector('.doc-tab.active .doc-name')?.textContent;
      return { overlayShown, overlayGone, a1, b3, name: name?.trim() };
    })()""")
    check(r["overlayShown"], "拖入时显示遮罩")
    check(r["overlayGone"], "松开后遮罩消失")
    check(r["a1"] == "名字", f"csv 内容加载 A1={r['a1']}")
    check(r["b3"] == "80", f"csv 数值识别 B3={r['b3']}")
    check(r.get("name") == "拖拽测试.csv", f"文件名联动: {r.get('name')!r}")

    # 最近打开已写入
    r = evalexpr("""(async () => {
      const list = await window.__SHEETPI__.listRecents();
      return list.map(e => e.name);
    })()""")
    check(isinstance(r, list) and any("拖拽测试.csv" in n for n in r), f"最近打开记录: {r}")

    # 18. 拖拽非表格文件 → 提示而不崩
    r = evalexpr("""(async () => {
      const dt = new DataTransfer();
      dt.items.add(new File(['x'], 'readme.txt', { type: 'text/plain' }));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true }));
      await new Promise(r => setTimeout(r, 400));
      return { toast: document.querySelector('.toast')?.textContent ?? '(无)', a1: window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet().getRange('A1').getDisplayValue() };
    })()""")
    check(r["toast"] == "只支持 .xlsx / .csv 文件", f"非表格文件提示: {r['toast']!r}")
    check(r["a1"] == "名字", "非表格文件不影响当前内容")

    # 19. 刷新恢复会话：重载页面后标签自动回来
    before = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const docs = S.docs().map(d => d.name);
      await new Promise(r => setTimeout(r, 5000)); // 等会话落盘
      return { names: docs, details: S.docs() };
    })()""")
    send("Page.reload", {"ignoreCache": True})
    time.sleep(9)
    after = evalexpr("""(() => ({
      tabs: [...document.querySelectorAll('.doc-tab .doc-name')].map(n => n.textContent.trim()),
      count: window.__SHEETPI__?.api?.getActiveWorkbook ? 1 : 0,
      status: document.querySelector('.status')?.textContent ?? '',
    }))()""")
    before_names = (before or {}).get("names", []) if isinstance(before, dict) else (before or [])
    # 会话恢复现在会尽量保存所有标签（个别放不下的大快照只跳过它自己），这里 3 个标签都应回来。
    after_tabs = (after or {}).get("tabs") or []
    check(isinstance(after, dict) and len(after_tabs) == len(before_names), f"刷新恢复标签数: {len(before_names)} → {len(after_tabs)}: {after_tabs}")
    check(isinstance(after, dict) and set(before_names) <= set(after_tabs), f"刷新恢复标签名: {after_tabs}")
    check(isinstance(after, dict) and bool(after.get("count")), "刷新后工作簿可继续编辑")


    # 19.5 多工作簿 LRU：加载超过阈值后释放非活动快照，再切换回来
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const snap = await S.getSnapshot();
      for (let i = 0; i < 6; i++) {
        await S.loadSnapshot(snap, 'lru-' + i + '.xlsx', null);
        await new Promise(r => setTimeout(r, 260));
      }
      const ds = S.docs();
      const evicted = ds.filter(d => d.evicted).length;
      const target = ds.find(d => d.name === 'lru-2.xlsx');
      await S.switchDoc(target?.key);
      await new Promise(r => setTimeout(r, 800));
      const wb = S.api.getActiveWorkbook();
      return { evicted, target: target?.name, active: [...document.querySelectorAll('.doc-tab.active .doc-name')].map(n => n.textContent), a1: wb.getActiveSheet().getRange(0, 0).getDisplayValue() };
    })()""")
    check(bool(r.get("evicted")), f"多工作簿 LRU 释放非活动快照: {r.get('evicted')}")
    check("lru-2.xlsx" in (r.get("active") or []), f"LRU 切换回目标标签: {r.get('active')}")
    check(bool(r.get("a1")), f"LRU 恢复快照内容: {r.get('a1')!r}")

    # 15.7d11 动画浮层（参数化）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const a = await S.runTask('animate-create', { kind: 'sine', title: '正弦测试', params: { A: 1, omega: 2 }, col: 2, row: 2 });
      const list = await S.runTask('animate-list', {});
      await new Promise(r => setTimeout(r, 500));
      const boxes = document.querySelectorAll('.anim-box').length;
      await S.runTask('animate-delete', { id: a.id });
      return { id: a.id, title: a.title, count: list.animations.length, boxes };
    })()""")
    check(r.get("id") and r.get("title") == "正弦测试" and int(r.get("count") or 0) >= 1 and int(r.get("boxes") or 0) >= 1, f"动画浮层创建/列表: {r}")

    # 15.7d12 HTML 页面（iframe sandbox）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const html = '<!doctype html><html><body style="margin:0;background:#0b1220"><canvas id="c"></canvas><script>const c=document.getElementById("c"),x=c.getContext("2d");function f(){c.width=innerWidth;c.height=innerHeight;x.fillStyle="#0b1220";x.fillRect(0,0,c.width,c.height);x.fillStyle="#fbbf24";x.beginPath();x.arc(c.width/2,c.height/2,10,0,7);x.fill();requestAnimationFrame(f)}f();<\\/script></body></html>';
      const p = await S.runTask('page-create', { title: '页面测试', html });
      const list = await S.runTask('page-list', {});
      const open = await S.runTask('page-open', { id: p.id });
      await new Promise(r => setTimeout(r, 400));
      const out = { title: open.opened, count: list.pages.length, overlay: !!document.querySelector('.page-overlay'), frame: !!document.querySelector('.page-frame') };
      await S.runTask('page-delete', { id: p.id });
      return out;
    })()""")
    check(r.get("title") == "页面测试" and int(r.get("count") or 0) >= 1 and r.get("overlay") and r.get("frame"), f"HTML 页面创建/打开/iframe: {r}")

    # 15.7d13 图表样式 / 条件格式 / 视图 / 目录
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.getSheetByName('图表测试') || wb.create('功能测试', 50, 10);
      wb.setActiveSheet(t);
      // 先写数据：前面的 LRU 用例可能已经把当前工作簿换成别的文件，这张表是新建的空表。
      // 空区域上建图现在会报错（以前悄悄建出一张空图，这个用例等于没测）
      t.getRange(0, 0, 4, 2).setValues([['类别', '值'], ['A', 10], ['B', 20], ['C', 30]]);
      await new Promise(r => setTimeout(r, 300));
      const c = await S.runTask('chart-create', { sheet: t.getSheetName(), range: 'A1:B4', kind: 'bar', title: '原图' });
      const u = await S.runTask('chart-update', { id: c.id, title: '改后', legend: 'bottom' });
      const cf = await S.runTask('conditional-format', { action: 'highRed', sheet: t.getSheetName(), range: 'B2:B4' });
      const z = await S.runTask('view', { action: 'zoom', ratio: 1.2 });
      const m = await S.runTask('view', { action: 'minimal', minimal: true });
      await new Promise(r => setTimeout(r, 300));
      const toc = await S.runTask('toc-create', {});
      return { title: u.title, legend: u.style?.legend, cf: cf.applied, zoom: z.zoom, minimal: m.minimal, minimalClass: document.querySelector('.app')?.classList.contains('minimal'), toc: toc.sheet };
    })()""")
    check(r.get("title") == "改后" and r.get("legend") == "bottom" and r.get("cf") == "highRed" and float(r.get("zoom") or 0) == 1.2 and r.get("minimalClass") and r.get("toc"), f"新增能力：图表样式/条件格式/视图/目录 {r}")

    # 15.7d22 @#/ 输入补全
    r = evalexpr("""(async () => {
      if (!document.querySelector('.agent-sidebar')) {
        document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
        await new Promise(r => setTimeout(r, 400));
      }
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      const type = (v) => { setter.call(ta, v); ta.dispatchEvent(new Event('input', { bubbles: true })); };
      type('@'); await new Promise(r => setTimeout(r, 250));
      const at = document.querySelectorAll('.agent-suggest-item').length;
      type('/'); await new Promise(r => setTimeout(r, 250));
      const slash = document.querySelectorAll('.agent-suggest-item').length;
      type('#'); await new Promise(r => setTimeout(r, 250));
      const hash = document.querySelectorAll('.agent-suggest-item').length;
      setter.call(ta, ''); ta.dispatchEvent(new Event('input', { bubbles: true }));
      return { at, slash, hash };
    })()""")
    check(int(r.get("at") or 0) >= 1 and int(r.get("slash") or 0) >= 1 and int(r.get("hash") or 0) >= 2, f"@#/ 输入补全: {r}")
    evalexpr("""(()=>{ document.querySelector('.agent-head-actions .agent-icon-btn[title=\"关闭\"]')?.click(); return true; })()""")

    # 15.7d33 语音序号选择 ask 选项（busy 时也要处理）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      let n = 0;
      S.agentMock = async () => {
        n++;
        if (n === 1) return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'a2', type: 'function', function: { name: 'ask_user', arguments: JSON.stringify({ question: '选哪个表？', options: ['工作表1', 'Sheet1'] }) } }] } }] };
        return { choices: [{ message: { role: 'assistant', content: '已选择' } }] };
      };
      if (!document.querySelector('.agent-sidebar')) {
        document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
        await new Promise(r => setTimeout(r, 400));
      }
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '选一个表'); ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      document.querySelector('.agent-composer .agent-btn.primary')?.click();
      for (let i = 0; i < 30; i++) { if (document.querySelector('.agent-ask-options button')) break; await new Promise(r => setTimeout(r, 100)); }
      const hadPanel = !!document.querySelector('.agent-ask-options button');
      setter.call(ta, '1'); ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      // busy 时没有“发送”按钮（变成停止），用 Enter 发送
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 700));
      const resolved = !document.querySelector('.agent-ask-options button');
      delete S.agentMock;
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { hadPanel, resolved };
    })()""")
    check(r.get("hadPanel") and r.get("resolved"), f"语音序号选择: {r}")

    # 15.7d32 ask_user 选项序号（侧栏）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      let n = 0;
      S.agentMock = async () => {
        n++;
        if (n === 1) return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'a1', type: 'function', function: { name: 'ask_user', arguments: JSON.stringify({ question: '选哪个表？', options: ['工作表1', 'Sheet1'] }) } }] } }] };
        return { choices: [{ message: { role: 'assistant', content: '已选择' } }] };
      };
      if (!document.querySelector('.agent-sidebar')) {
        document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
        await new Promise(r => setTimeout(r, 400));
      }
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '选一个表'); ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      document.querySelector('.agent-composer .agent-btn.primary')?.click();
      for (let i = 0; i < 30; i++) { if (document.querySelector('.agent-ask-options button')) break; await new Promise(r => setTimeout(r, 100)); }
      const opts = [...document.querySelectorAll('.agent-ask-options button')].map(b => b.textContent);
      document.querySelector('.agent-ask-options button')?.click();
      await new Promise(r => setTimeout(r, 600));
      const resolved = !document.querySelector('.agent-ask-options button');
      delete S.agentMock;
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { opts, resolved };
    })()""")
    check(len(r.get("opts") or []) >= 2 and str((r.get("opts") or [""])[0]).startswith("1.") and r.get("resolved"), f"ask_user 选项序号: {r}")

    # 15.7d34 环境注入当前工作簿（切换后跟着变）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; let cap = null;
      S.agentMock = async (o) => { cap = o.messages; return { choices: [{ message: { role: 'assistant', content: '好' } }] }; };
      if (!document.querySelector('.agent-sidebar')) {
        document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
        await new Promise(r => setTimeout(r, 400));
      }
      await S.runTask('new-workbook');
      await new Promise(r => setTimeout(r, 700));
      const newName = S.docs()[S.docs().length - 1]?.name ?? '';
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '当前是什么'); ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      for (let i = 0; i < 30 && !cap; i++) await new Promise(r => setTimeout(r, 100));
      const content = String((cap || []).map(m => m.content).join(' '));
      delete S.agentMock;
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { newName, hasNew: content.includes(newName), hasWb: content.includes('工作簿=') };
    })()""")
    check(r.get("hasWb") and r.get("hasNew"), f"环境注入当前工作簿: {r}")

    # 15.7d39 图表增强参数（平滑/虚线/双轴/标签）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('图表增强测试', 40, 4);
      t.getRange(0, 0, 4, 2).setValues([['月份', '值'], ['M1', 1], ['M2', 2], ['M3', 3]]);
      wb.setActiveSheet(t);
      await new Promise(r => setTimeout(r, 300));
      const res = await S.runTask('chart-create', { range: 'A1:B4', kind: 'line', smooth: true, dashed: true, dataLabels: true, title: '平滑虚线' });
      return { id: res.id, kind: res.kind, count: S.charts().length };
    })()""")
    check(bool(r.get("id")) and r.get("kind") == "line" and int(r.get("count") or 0) >= 1, f"图表增强参数: {r}")

    # 15.7d37 无图表时 screenshot 回退视口
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      // 确保当前没有图表
      for (const c of (S.charts?.() ?? [])) { try { await S.runTask('chart-delete', { id: c.id }); } catch {} }
      await new Promise(r => setTimeout(r, 300));
      const res = await S.agentRun('screenshot', { target: 'chart', purpose: '检查图表' });
      return { target: res.target, hasImage: String(res.image || '').startsWith('data:image/'), note: res.note || '' };
    })()""")
    check(r.get("target") == "viewport" and r.get("hasImage") and r.get("note"), f"无图表截图回退: {r}")

    # 15.7d38 页面截图（canvas 页面）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const html = '<!doctype html><html><body style="margin:0"><canvas id="c" width="240" height="140"></canvas><script>const c=document.getElementById("c"),x=c.getContext("2d");x.fillStyle="#334155";x.fillRect(0,0,240,140);<\\/script></body></html>';
      const pg = await S.runTask('page-create', { title: '画布测试', html });
      await S.runTask('page-open', { id: pg.id });
      await new Promise(r => setTimeout(r, 900));
      const res = await S.agentRun('capture_page', {});
      const img = new Image();
      img.src = String(res.image || '');
      try { await img.decode(); } catch { /* ignore */ }
      const out = { prefix: String(res.image || '').slice(0, 22), title: res.pageTitle, pngBtn: String(document.querySelector('.page-actions')?.textContent || '').includes('导出 PNG'), w: img.naturalWidth || img.width, h: img.naturalHeight || img.height };
      await S.runTask('page-delete', { id: pg.id });
      await new Promise(r => setTimeout(r, 300));
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      return out;
    })()""")
    # 页面仍在 sandbox="allow-scripts" 里（1.6 的安全修复）；截图由宿主在禁用脚本的隐藏同源 iframe 里完成，
    # 返回的应该是整页（约等于页面 iframe 的宽高），而不是页面里那张 240×140 的 canvas。
    check(str(r.get("prefix") or "").startswith("data:image/") and r.get("title") == "画布测试" and r.get("pngBtn") and int(r.get("w") or 0) > 300, f"页面截图: {r}")

    # 15.7d36 助手读取页面图片（vision）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const c = document.createElement('canvas'); c.width = 120; c.height = 80;
      const x = c.getContext('2d'); x.fillStyle = '#0891b2'; x.fillRect(0, 0, 120, 80);
      const dataUrl = c.toDataURL('image/png');
      const pg = await S.runTask('page-create', { title: '图片测试', html: `<img src="${dataUrl}" style="max-width:100%">` });
      await S.runTask('page-open', { id: pg.id });
      await new Promise(r => setTimeout(r, 600));
      const res = await S.agentRun('read_page_image', {});
      const img = new Image();
      img.src = String(res.image || '');
      try { await img.decode(); } catch { /* ignore */ }
      const out = { prefix: String(res.image || '').slice(0, 22), title: res.pageTitle, pngBtn: String(document.querySelector('.page-actions')?.textContent || '').includes('导出 PNG'), w: img.naturalWidth || img.width, h: img.naturalHeight || img.height };
      await S.runTask('page-delete', { id: pg.id });
      await new Promise(r => setTimeout(r, 300));
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      return out;
    })()""")
    check(str(r.get("prefix") or "").startswith("data:image/") and r.get("title") == "图片测试", f"助手读取页面图片: {r}")

    # 15.7d35 表格区域粘贴截图 → 图片页面
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const before = S.pages().length;
      const c = document.createElement('canvas'); c.width = 40; c.height = 30;
      const x = c.getContext('2d'); x.fillStyle = '#e11d48'; x.fillRect(0, 0, 40, 30);
      const blob = await new Promise(r => c.toBlob(r, 'image/png'));
      const dt = new DataTransfer(); dt.items.add(new File([blob], 'shot.png', { type: 'image/png' }));
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 900));
      const after = S.pages().length;
      const overlay = !!document.querySelector('.page-overlay');
      const list = (await S.runTask('page-list')).pages || [];
      const created = list.find(p => String(p.title || '').startsWith('截图 '));
      if (created) { await S.runTask('page-delete', { id: created.id }); }
      await new Promise(r => setTimeout(r, 300));
      return { before, after, overlay };
    })()""")
    check(int(r.get("after") or 0) > int(r.get("before") or 0) and r.get("overlay"), f"粘贴截图生成页面: {r}")

    # 15.7d31 新建/切换工作簿（AI 任务）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const before = document.querySelectorAll('.doc-tab').length;
      await S.runTask('new-workbook');
      await new Promise(r => setTimeout(r, 600));
      const after = document.querySelectorAll('.doc-tab').length;
      const docs = S.docs();
      const firstName = docs[0]?.name;
      await S.runTask('switch-workbook', { name: firstName });
      await new Promise(r => setTimeout(r, 600));
      return { before, after, docs: docs.length, firstName };
    })()""")
    check(int(r.get("after") or 0) > int(r.get("before") or 0) and int(r.get("docs") or 0) >= 2, f"新建工作簿: {r}")

    # 15.7d30 录音识别无 Key 提示
    r = evalexpr("""(async () => {
      document.querySelector('button[aria-label="打开语音助手"]')?.click();
      await new Promise(r => setTimeout(r, 500));
      const btn = [...document.querySelectorAll('.voice-tools .voice-tool')].find(b => b.getAttribute('aria-label') === '录音识别');
      btn?.click();
      await new Promise(r => setTimeout(r, 800));
      const need = document.querySelector('.voice-tip')?.textContent ?? "";
      const out = { needKey: /API Key|未连接/.test(need) };
      document.querySelector('.voice-head-actions .voice-icon-btn:last-child')?.click();
      await new Promise(r => setTimeout(r, 200));
      return out;
    })()""")
    check(r.get("needKey"), f"录音识别无 Key 提示: {r}")

    # 15.7d29 实时对话入口
    r = evalexpr("""(async () => {
      document.querySelector('button[aria-label="打开语音助手"]')?.click();
      await new Promise(r => setTimeout(r, 500));
      const buttons = [...document.querySelectorAll('.voice-tools .voice-tool')].map(b => b.getAttribute('aria-label'));
      const out = { realtime: buttons.includes('实时对话') };
      document.querySelector('.voice-head-actions .voice-icon-btn:last-child')?.click();
      await new Promise(r => setTimeout(r, 200));
      return out;
    })()""")
    check(r.get("realtime"), f"实时对话入口: {r}")

    # 15.7d28 录音识别按钮（DeepSeek ASR）
    r = evalexpr("""(async () => {
      document.querySelector('button[aria-label="打开语音助手"]')?.click();
      await new Promise(r => setTimeout(r, 500));
      const buttons = [...document.querySelectorAll('.voice-tools .voice-tool')].map(b => b.getAttribute('aria-label'));
      const hasRec = buttons.includes('录音识别');
      document.querySelector('.voice-head-actions .voice-icon-btn:last-child')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { hasRec };
    })()""")
    check(r.get("hasRec"), f"录音识别按钮: {r}")

    # 15.7d27 语音模式系统提示（口语化）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; let cap = null;
      S.agentMock = async (o) => { cap = o.messages; return { choices: [{ message: { role: 'assistant', content: '好' } }] }; };
      document.querySelector('button[aria-label="打开语音助手"]')?.click();
      await new Promise(r => setTimeout(r, 500));
      const ta = document.querySelector('.voice-input-row input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(ta, '你好'); ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      for (let i = 0; i < 30 && !cap; i++) await new Promise(r => setTimeout(r, 100));
      const sys = String((cap || [])[0]?.content ?? '');
      delete S.agentMock;
      document.querySelector('.voice-head-actions .voice-icon-btn:last-child')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { voiceHint: sys.includes('[语音模式]') };
    })()""")
    check(r.get("voiceHint"), f"语音模式系统提示: {r}")

    # 15.7d26 语音：自动对话/唤醒词/声音设置
    r = evalexpr("""(async () => {
      document.querySelector('button[aria-label="打开语音助手"]')?.click();
      await new Promise(r => setTimeout(r, 500));
      const buttons = [...document.querySelectorAll('.voice-tools .voice-tool')].map(b => b.getAttribute('aria-label'));
      document.querySelector('.voice-head-actions .voice-icon-btn:last-child')?.click();
      await new Promise(r => setTimeout(r, 200));
      document.querySelector('button[title="设置"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('.settings-tab')].find(b => b.textContent.trim() === '智能')?.click();
      await new Promise(r => setTimeout(r, 400));
      const labels = [...document.querySelectorAll('.ai-settings .pref-label')].map(x => x.textContent);
      document.querySelector('.settings-close')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { auto: buttons.includes('自动对话'), wake: buttons.includes('唤醒监听'), hasVoiceSettings: labels.includes('语音声音') && labels.some(x => x.includes('语速')) && labels.includes('语音唤醒词') && labels.includes('语音识别敏感度') };
    })()""")
    check(r.get("auto") and r.get("wake") and r.get("hasVoiceSettings"), f"语音自动对话/唤醒词/声音设置: {r}")

    # 15.7d25 语音/侧栏切换按钮 + orb 互斥
    r = evalexpr("""(async () => {
      document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
      await new Promise(r => setTimeout(r, 400));
      const out = { sidebar: !!document.querySelector('.agent-sidebar'), orb: !!document.querySelector('.siri-orb'), voiceBtn: !!document.querySelector('button[aria-label="切换到语音助手"]') };
      document.querySelector('button[aria-label="切换到语音助手"]')?.click();
      await new Promise(r => setTimeout(r, 400));
      out.panel = !!document.querySelector('.voice-panel');
      out.sidebarAfter = !!document.querySelector('.agent-sidebar');
      document.querySelector('.voice-head-actions .voice-icon-btn:last-child')?.click();
      await new Promise(r => setTimeout(r, 300));
      out.orbAfter = !!document.querySelector('.siri-orb');
      return out;
    })()""")
    check(r.get("sidebar") and not r.get("orb") and r.get("voiceBtn") and r.get("panel") and not r.get("sidebarAfter") and r.get("orbAfter"), f"语音/侧栏切换与 orb 互斥: {r}")

    # 15.7d24 上传附件
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__; let cap = null;
      S.agentMock = async (o) => { cap = o.messages; return { choices: [{ message: { role: 'assistant', content: '收到附件。' } }] }; };
      if (!document.querySelector('.agent-sidebar')) {
        document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
        await new Promise(r => setTimeout(r, 400));
      }
      const btn = !!document.querySelector('button[aria-label="上传附件"]');
      const input = document.querySelector('.agent-composer input[type=file]');
      const dt = new DataTransfer();
      dt.items.add(new File(['hello 附件内容'], 'note.txt', { type: 'text/plain' }));
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 400));
      const chips = document.querySelectorAll('.agent-file-chip').length;
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '看看附件'); ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      document.querySelector('.agent-composer .agent-btn.primary')?.click();
      for (let i = 0; i < 30 && !cap; i++) await new Promise(r => setTimeout(r, 100));
      const user = String((cap || []).filter(m => m.role === 'user').map(m => m.content).join(''));
      delete S.agentMock;
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { btn, chips, attach: user.includes('[附件] note.txt') };
    })()""")
    check(r.get("btn") and int(r.get("chips") or 0) >= 1 and r.get("attach"), f"上传附件: {r}")

    # 15.7d23 语音常驻监听/需要操作提示
    r = evalexpr("""(async () => {
      document.querySelector('button[aria-label="打开语音助手"]')?.click();
      await new Promise(r => setTimeout(r, 450));
      const wake = [...document.querySelectorAll('.voice-tools .voice-tool')].map(b => b.getAttribute('aria-label')).join(" ");
      const need = document.querySelector('.voice-tip')?.textContent ?? "";
      const out = { wake: wake.includes("唤醒监听"), need: !!need.trim() };
      document.querySelector('.voice-head-actions .voice-icon-btn:last-child')?.click();
      await new Promise(r => setTimeout(r, 200));
      return out;
    })()""")
    check(r.get("wake") and r.get("need"), f"语音常驻监听/需要操作提示: {r}")

    # 15.7d21 语音助手面板（与侧栏互斥）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      S.agentMock = async () => ({ choices: [{ message: { role: 'assistant', content: '语音回复' } }] });
      document.querySelector('button[aria-label="打开语音助手"]')?.click();
      await new Promise(r => setTimeout(r, 400));
      const out = { panel: !!document.querySelector('.voice-panel'), sidebar: !!document.querySelector('.agent-sidebar') };
      document.querySelector('.voice-head-actions .voice-icon-btn')?.click();
      await new Promise(r => setTimeout(r, 300));
      out.sidebarAfter = !!document.querySelector('.agent-sidebar');
      out.panelAfter = !!document.querySelector('.voice-panel');
      delete S.agentMock;
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      return out;
    })()""")
    check(r.get("panel") and not r.get("sidebar") and r.get("sidebarAfter") and not r.get("panelAfter"), f"语音助手互斥切换: {r}")

    # 15.7d20 用户框选截图
    r = evalexpr("""(async () => {
      if (!document.querySelector('.agent-sidebar')) {
        document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
        await new Promise(r => setTimeout(r, 400));
      }
      document.querySelector('button[aria-label="框选截图"]')?.click();
      await new Promise(r => setTimeout(r, 250));
      return { overlay: !!document.querySelector('.capture-overlay'), btn: !!document.querySelector('button[aria-label="框选截图"]') };
    })()""")
    check(r.get("overlay"), f"截图框选覆盖层: {r}")
    send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": 300, "y": 300, "button": "left", "clickCount": 1})
    send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": 700, "y": 560, "button": "left"})
    send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": 700, "y": 560, "button": "left", "clickCount": 1})
    time.sleep(2)
    r = evalexpr("""(()=>({ items: document.querySelectorAll('.agent-attach-item').length }))()""")
    check(int(r.get("items") or 0) >= 1, f"用户截图进入对话框: {r}")
    evalexpr("""(()=>{ document.querySelector('.agent-attach-del')?.click(); document.querySelector('.agent-head-actions .agent-icon-btn[title=\"关闭\"]')?.click(); return true; })()""")

    # 15.7d19 SQL 查询任务
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('SQL任务测试', 30, 4);
      t.getRange(0, 0, 4, 2).setValues([['城市', '金额'], ['上海', 10], ['北京', 20], ['上海', 30]]);
      wb.setActiveSheet(t);
      await new Promise(r => setTimeout(r, 300));
      const res = await S.runTask('sql-query', { sql: 'SELECT 城市, SUM(金额) AS 总金额 FROM data GROUP BY 城市 ORDER BY 总金额 DESC', sheet: 'SQL任务测试' });
      return { columns: res.columns, first: res.rows?.[0] };
    })()""")
    check(r.get("columns") == ["城市", "总金额"] and (r.get("first") or [None])[1] == 40, f"SQL 查询任务: {r}")

    # 15.7d18 页面写回表格（confirm 允许）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const sh = wb.getActiveSheet();
      window.confirm = () => true;
      const html = '<!doctype html><html><body><script>setTimeout(function(){parent.postMessage({type:"sheetpi:setRange",range:"C3",values:[["Y"]]},"*")},400);<\\/script></body></html>';
      const p = await S.runTask('page-create', { title: '写回测试页', html });
      await S.runTask('page-open', { id: p.id });
      await new Promise(r => setTimeout(r, 1200));
      const v = sh.getRange(2, 2).getDisplayValue();
      await S.runTask('page-delete', { id: p.id });
      return { v };
    })()""")
    check(str(r.get("v")) == "Y", f"页面写回表格: {r}")

    # 15.7d17 行列/去重/格式刷/分组/网格线
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('操作测试', 60, 12);
      wb.setActiveSheet(t);
      t.getRange(0, 0, 5, 1).setValues([['k'],['x'],['y'],['x'],['z']]);
      t.setActiveRange(t.getRange(0, 0, 5, 1));
      await new Promise(r => setTimeout(r, 250));
      const ins = await S.runTask('rows-cols', { action: 'insert-rows', index: 1, count: 1, sheet: '操作测试' });
      const del = await S.runTask('rows-cols', { action: 'delete-rows', index: 1, count: 1, sheet: '操作测试' });
      const d = await S.runTask('dedup', { remove: true, sheet: '操作测试', range: 'A1:A5' });
      const paint = await S.runTask('format-paint', { source: 'A1', target: 'A2:A3', sheet: '操作测试' });
      const g = await S.runTask('group', { action: 'create', kind: 'row', start: 1, count: 2, sheet: '操作测试' });
      const gl = await S.runTask('view', { action: 'gridlines', on: false, sheet: '操作测试' });
      const gl2 = await S.runTask('view', { action: 'gridlines', on: true, sheet: '操作测试' });
      return { ins: ins.count, del: del.count, removed: d.removed, painted: paint.painted, gid: g.id, grid: gl.gridlines, grid2: gl2.gridlines };
    })()""")
    check(r.get("ins") == 1 and r.get("del") == 1 and int(r.get("removed") or 0) >= 1 and r.get("painted") and r.get("gid") and r.get("grid") is False and r.get("grid2") is True, f"行列/去重/格式刷/分组/网格线: {r}")

    # 15.7d16 页面画廊
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const a = await S.runTask('page-create', { title: '画廊A', html: '<!doctype html><html><body>a</body></html>' });
      const b = await S.runTask('page-create', { title: '画廊B', html: '<!doctype html><html><body>b</body></html>' });
      await new Promise(r => setTimeout(r, 300));
      document.querySelector('button[aria-label="打开页面列表"]')?.click();
      await new Promise(r => setTimeout(r, 500));
      const out = { cards: document.querySelectorAll('.page-card').length, frames: document.querySelectorAll('.page-card-frame').length };
      document.querySelector('.page-list-actions .page-btn:last-child')?.click();
      await new Promise(r => setTimeout(r, 200));
      await S.runTask('page-delete', { id: a.id });
      await S.runTask('page-delete', { id: b.id });
      return out;
    })()""")
    check(int(r.get("cards") or 0) >= 3 and int(r.get("frames") or 0) >= 2, f"页面画廊卡片/缩略图: {r}")

    # 15.7d15 页面兜底/保存/重命名
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const p = await S.runTask('page-create', { title: '保存页' });
      await new Promise(r => setTimeout(r, 800));
      const list = await S.runTask('page-list', {});
      const open = await S.runTask('page-open', { id: p.id });
      await new Promise(r => setTimeout(r, 400));
      const out = { iframe: !!document.querySelector('.page-frame'), title: open.opened, saved: (list.pages || []).some(x => x.title === '保存页') };
      await S.runTask('page-delete', { id: p.id });
      return out;
    })()""")
    check(r.get("iframe") and r.get("title") == "保存页" and r.get("saved"), f"页面兜底/保存/重命名入口: {r}")

    # 15.7d14 页面上下文：当前页面 + page-update
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const p = await S.runTask('page-create', { title: '上下文页', html: '<!doctype html><html><body style="background:#111"></body></html>' });
      await S.runTask('page-open', { id: p.id });
      await new Promise(r => setTimeout(r, 500));
      const ctx = await S.agentRun('get_context', {});
      const upd = await S.runTask('page-update', { id: p.id, title: '上下文页2' });
      const list = await S.runTask('page-list', {});
      await S.runTask('page-delete', { id: p.id });
      return { active: ctx.activePage, pages: (ctx.pages || []).length, title: upd.title, has: (list.pages || []).some(x => x.title === '上下文页2') };
    })()""")
    check(r.get("active") == "上下文页" and int(r.get("pages") or 0) >= 1 and r.get("title") == "上下文页2" and r.get("has"), f"页面上下文/page-update: {r}")

    # 15.7d40 clear-range 的确认卡（取消、执行、撤销）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('清除验收', 40, 8);
      t.getRange(0, 0, 4, 2).setValues([['项目', '金额'], ['甲', 12345], ['乙', 250000], ['丙', 8000]]);
      wb.setActiveSheet(t);
      await new Promise(r => setTimeout(r, 300));
      const calls = [];
      S.agentMock = async (opts) => {
        const msgs = opts.messages || [];
        let lastUser = -1;
        for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { lastUser = i; break; }
        const tools = msgs.slice(lastUser + 1).filter(m => m.role === 'tool');
        calls.push({ user: String(msgs[lastUser]?.content || ''), tools: tools.map(m => String(m.content || '')) });
        if (tools.length === 0) {
          return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
            id: 'call_' + calls.length, type: 'function',
            function: { name: 'task', arguments: JSON.stringify({ task: 'clear-range', params: { sheet: '清除验收', range: 'B2:B4', what: 'content' } }) }
          }] } }] };
        }
        return { choices: [{ message: { role: 'assistant', content: '好的' } }] };
      };
      if (!document.querySelector('.agent-sidebar')) {
        document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
        await new Promise(r => setTimeout(r, 400));
      }
      const mb = document.querySelector('.agent-status-mode');
      for (let i = 0; i < 3 && mb && mb.textContent !== '自主'; i++) { mb.click(); await new Promise(r => setTimeout(r, 100)); }
      const modeText = mb ? mb.textContent : '';
      const sendMsg = async (text) => {
        const ta = document.querySelector('.agent-inputbox textarea');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, text); ta.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => setTimeout(r, 120));
        document.querySelector('.agent-composer .agent-btn.primary')?.click();
      };
      await sendMsg('清空清除验收里金额列数据区的内容');
      for (let i = 0; i < 50 && !document.querySelector('.agent-confirm'); i++) await new Promise(r => setTimeout(r, 100));
      const card1 = !!document.querySelector('.agent-confirm');
      const card1Text = document.querySelector('.agent-confirm')?.textContent || '';
      [...document.querySelectorAll('.agent-confirm .agent-btn')].find(b => String(b.textContent || '').trim() === '取消')?.click();
      for (let i = 0; i < 60 && !(calls.length >= 2 && calls[1].tools.length >= 1); i++) await new Promise(r => setTimeout(r, 100));
      const cancelTool = calls[1]?.tools?.[0] || '';
      await new Promise(r => setTimeout(r, 300));
      const vals = () => [t.getRange('B2').getDisplayValue(), t.getRange('B3').getDisplayValue(), t.getRange('B4').getDisplayValue()];
      const beforeVals = vals();
      await sendMsg('清空清除验收里金额列数据区的内容');
      for (let i = 0; i < 50 && !document.querySelector('.agent-confirm'); i++) await new Promise(r => setTimeout(r, 100));
      const card2Text = document.querySelector('.agent-confirm')?.textContent || '';
      const note2 = document.querySelector('.agent-confirm-note')?.textContent || '';
      const hint2 = document.querySelector('.agent-confirm-hint')?.textContent || '';
      const callsBeforeExec = calls.length;
      document.querySelector('.agent-confirm .agent-btn.primary')?.click();
      for (let i = 0; i < 80 && !(calls.length > callsBeforeExec && calls[calls.length - 1].tools.length >= 1); i++) await new Promise(r => setTimeout(r, 100));
      const receiptTool = calls[calls.length - 1]?.tools?.[0] || '';
      await new Promise(r => setTimeout(r, 300));
      const afterVals = vals();
      const undos = [...document.querySelectorAll('.agent-undo')];
      const undoBtn = undos.length > 0;
      undos[undos.length - 1]?.click();
      await new Promise(r => setTimeout(r, 400));
      const undoVals = vals();
      delete S.agentMock;
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { modeText, card1, card1Text, calls: calls.length, cancelTool, beforeVals, card2Text, note2, hint2, receiptTool, afterVals, undoBtn, undoVals, cleared: !S.agentMock };
    })()""")
    try:
        receipt = json.loads(r.get("receiptTool") or "{}")
    except Exception:
        receipt = {}
    check(r.get("modeText") == "自主" and r.get("card1"), f"clear-range：自主档下 danger 仍弹确认卡: {r.get('modeText')} / card={r.get('card1')}")
    check(r.get("cancelTool") == '{"cancelled":true,"reason":"用户取消"}', f"clear-range：取消确认 → cancelled tool 消息: {r.get('cancelTool')}")
    check(r.get("beforeVals") == ["12345", "250000", "8000"], f"clear-range：取消后数据不动: {r.get('beforeVals')}")
    c2 = str(r.get("card2Text") or "")
    check("清除" in c2 and "3 个有内容的单元格：B2=12345、B3=250000、B4=8000" in c2 and "执行后可撤销" in c2,
          f"clear-range：确认卡附注（可撤销）: note={r.get('note2')} hint={r.get('hint2')}")
    check(r.get("note2") == "将清除 3 个有内容的单元格：B2=12345、B3=250000、B4=8000（可撤销）", f"clear-range：确认卡附注文案: {r.get('note2')}")
    check(receipt.get("sheet") == "清除验收" and receipt.get("range") == "B2:B4" and receipt.get("what") == "content"
          and receipt.get("clearedCells") == 3 and receipt.get("undoable") is True, f"clear-range：回执字段: {receipt}")
    check(all(str(v) == "" for v in (r.get("afterVals") or [])), f"clear-range：执行后 B2:B4 清空: {r.get('afterVals')}")
    check(r.get("undoBtn") is True and r.get("undoVals") == ["12345", "250000", "8000"], f"clear-range：撤销后三个值回来: undoBtn={r.get('undoBtn')} vals={r.get('undoVals')}")

    # 15.7d41 主人那句话：助手一句话完成「把 amount 列除以 10000 存为 amount_wan 列，然后删除 amount 列」
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('万元验收', 40, 8);
      t.getRange(0, 0, 4, 2).setValues([['item', 'amount'], ['甲', 12345], ['乙', 250000], ['丙', 8000]]);
      wb.setActiveSheet(t);
      await new Promise(r => setTimeout(r, 300));
      const tasks = [
        { task: 'write-range', params: { sheet: '万元验收', range: 'C1', values: [['amount_wan']] } },
        { task: 'formula-write', params: { sheet: '万元验收', range: 'C2:C4', formula: '=B2/10000' } },
        { task: 'copy-range', params: { sheet: '万元验收', source: 'C2:C4', target: 'C2:C4', what: 'values' } },
        { task: 'rows-cols', params: { sheet: '万元验收', action: 'delete-cols', range: 'B:B' } },
      ];
      const rounds = [];
      S.agentMock = async (opts) => {
        const msgs = opts.messages || [];
        let lastUser = -1;
        for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { lastUser = i; break; }
        const tools = msgs.slice(lastUser + 1).filter(m => m.role === 'tool');
        rounds.push(tools.map(m => String(m.content || '')));
        const n = tools.length;
        if (n < tasks.length) {
          const call = tasks[n];
          return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
            id: 'call_' + (n + 1), type: 'function',
            function: { name: 'task', arguments: JSON.stringify(call) }
          }] } }] };
        }
        return { choices: [{ message: { role: 'assistant', content: '已把 amount 列换算成 amount_wan 列，并删除 amount 列。' } }] };
      };
      if (!document.querySelector('.agent-sidebar')) {
        document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
        await new Promise(r => setTimeout(r, 400));
      }
      const mb = document.querySelector('.agent-status-mode');
      for (let i = 0; i < 3 && mb && mb.textContent !== '自主'; i++) { mb.click(); await new Promise(r => setTimeout(r, 100)); }
      const modeText = mb ? mb.textContent : '';
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '把 amount 列除以 10000 存为 amount_wan 列，然后删除 amount 列');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 120));
      document.querySelector('.agent-composer .agent-btn.primary')?.click();
      let confirmCount = 0, confirmText = '', confirmClicked = false;
      for (let i = 0; i < 300 && rounds.length < tasks.length + 1; i++) {
        const card = document.querySelector('.agent-confirm');
        if (card && !confirmClicked) {
          confirmCount++;
          confirmText = card.textContent || '';
          confirmClicked = true;
          card.querySelector('.agent-btn.primary')?.click();
        } else if (!card) {
          confirmClicked = false;
        }
        await new Promise(r => setTimeout(r, 100));
      }
      await new Promise(r => setTimeout(r, 500));
      const finalTools = rounds.length ? rounds[rounds.length - 1] : [];
      const asst = [...document.querySelectorAll('.agent-msg.assistant .md')];
      const finalText = asst.length ? String(asst[asst.length - 1].textContent || '') : '';
      const gridOf = (h, w) => t.getRange(0, 0, h, w).getCellDatas().map(row => row.map(x => x ? (x.f ? '=' + String(x.f).replace(/^=/, '') : JSON.stringify(x.v ?? null)) : '∅'));
      const finalGrid = gridOf(4, 2);
      const undos = [...document.querySelectorAll('.agent-undo')];
      const undoCount = undos.length;
      undos[undos.length - 1]?.click();
      await new Promise(r => setTimeout(r, 500));
      const undoGrid = gridOf(4, 3);
      delete S.agentMock;
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      return { modeText, rounds: rounds.length, finalTools, confirmCount, confirmText, finalText, finalGrid, undoCount, undoGrid, cleared: !S.agentMock };
    })()""")
    try:
        tools = [json.loads(x) for x in (r.get("finalTools") or [])]
    except Exception:
        tools = []
    check(r.get("modeText") == "自主", f"主人场景：权限档为自主: {r.get('modeText')}")
    check(len(tools) == 4 and all("error" not in t for t in tools), f"主人场景：四步工具调用依次执行且无 error: {len(tools)} / {[t.get('error') for t in tools]}")
    ctext = str(r.get("confirmText") or "")
    check(r.get("confirmCount") == 1 and "delete-cols" in ctext and "执行后可撤销" in ctext,
          f"主人场景：只有删除列弹确认卡（可撤销）: count={r.get('confirmCount')} text={ctext[:120]}")
    if len(tools) >= 1:
        check(tools[0].get("written") == 1 and str(tools[0].get("range", "")).startswith("C1") and tools[0].get("sheet") == "万元验收",
              f"主人场景：第1步 write-range 回执: {tools[0]}")
    else:
        check(False, "主人场景：第1步 write-range 回执缺失")
    if len(tools) >= 2:
        check(tools[1].get("written") == 3 and tools[1].get("formula") == "=B2/10000" and tools[1].get("range") == "C2:C4",
              f"主人场景：第2步 formula-write 回执: {tools[1]}")
    else:
        check(False, "主人场景：第2步 formula-write 回执缺失")
    if len(tools) >= 3:
        t3 = {k: v for k, v in tools[2].items() if k != "_hint"}
        check(t3 == {"sheet": "万元验收", "source": "C2:C4", "range": "C2:C4", "what": "values", "cells": 3, "formulasReplaced": 3, "undoable": True},
              f"主人场景：第3步 copy-range 回执: {tools[2]}")
    else:
        check(False, "主人场景：第3步 copy-range 回执缺失")
    if len(tools) >= 4:
        check(tools[3].get("action") == "delete-cols" and tools[3].get("index") == 1 and tools[3].get("count") == 1 and tools[3].get("undoable") is True,
              f"主人场景：第4步 rows-cols 回执: {tools[3]}")
    else:
        check(False, "主人场景：第4步 rows-cols 回执缺失")
    ftext = str(r.get("finalText") or "")
    check("amount_wan" in ftext and not str(r.get("error") or ""), f"主人场景：助手给出完成回复: {ftext[:60]}")
    final_grid = r.get("finalGrid") or []
    check(final_grid == [['"item"', '"amount_wan"'], ['"甲"', '1.2345'], ['"乙"', '25'], ['"丙"', '0.8']]
          and not any(("#REF!" in c or c.startswith("=")) for row in final_grid for c in row),
          f"主人场景：最终结果纯数值无公式/无 #REF!: {final_grid}")
    undo_grid = r.get("undoGrid") or []
    check(undo_grid == [['"item"', '"amount"', '"amount_wan"'], ['"甲"', '12345', '1.2345'], ['"乙"', '250000', '25'], ['"丙"', '8000', '0.8']],
          f"主人场景：撤销一步后 amount 列回来、列顺序和数据还原: {undo_grid}")

    # 15.7d42 不弹卡的 write（整列移动、插入单元格）和弹卡的 danger（删除单元格）
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('移动验收', 40, 8);
      t.getRange(0, 0, 4, 3).setValues([['item', 'amount', 'note'], ['甲', 12345, 'n1'], ['乙', 250000, 'n2'], ['丙', 8000, 'n3']]);
      wb.setActiveSheet(t);
      await new Promise(r => setTimeout(r, 300));
      const tasks = [
        { task: 'move-region', params: { sheet: '移动验收', source: 'C:C', target: 'A:A', by: 'cols' } },
        { task: 'shift-range', params: { sheet: '移动验收', range: 'B2:B3', op: 'insert' } },
        { task: 'shift-range', params: { sheet: '移动验收', range: 'C2:C3', op: 'delete' } },
      ];
      const rounds = [];
      S.agentMock = async (opts) => {
        const msgs = opts.messages || [];
        let lastUser = -1;
        for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { lastUser = i; break; }
        const tools = msgs.slice(lastUser + 1).filter(m => m.role === 'tool');
        rounds.push(tools.map(m => String(m.content || '')));
        const n = tools.length;
        if (n < tasks.length) {
          const call = tasks[n];
          return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
            id: 'call_' + (n + 1), type: 'function', function: { name: 'task', arguments: JSON.stringify(call) }
          }] } }] };
        }
        return { choices: [{ message: { role: 'assistant', content: '已移动列并完成插入删除。' } }] };
      };
      if (!document.querySelector('.agent-sidebar')) {
        document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
        await new Promise(r => setTimeout(r, 400));
      }
      const mb = document.querySelector('.agent-status-mode');
      for (let i = 0; i < 3 && mb && mb.textContent !== '自主'; i++) { mb.click(); await new Promise(r => setTimeout(r, 100)); }
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '先移列，再在 B2:B3 插入，再删除 C2:C3'); ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 120));
      document.querySelector('.agent-composer .agent-btn.primary')?.click();
      let confirmCount = 0, confirmNote = '', confirmText = '', confirmClicked = false;
      for (let i = 0; i < 300 && rounds.length < tasks.length + 1; i++) {
        const card = document.querySelector('.agent-confirm');
        if (card && !confirmClicked) {
          confirmCount++;
          confirmNote = card.querySelector('.agent-confirm-note')?.textContent || '';
          confirmText = card.textContent || '';
          confirmClicked = true;
          card.querySelector('.agent-btn.primary')?.click();
        } else if (!card) {
          confirmClicked = false;
        }
        await new Promise(r => setTimeout(r, 100));
      }
      await new Promise(r => setTimeout(r, 500));
      const finalTools = rounds.length ? rounds[rounds.length - 1] : [];
      const grid = t.getRange(0, 0, 6, 3).getCellDatas().map(row => row.map(x => x ? (x.f ? '=' + String(x.f).replace(/^=/, '') : JSON.stringify(x.v ?? null)) : '∅'));
      const finalText = (() => { const a = [...document.querySelectorAll('.agent-msg.assistant .md')]; return a.length ? String(a[a.length - 1].textContent || '') : ''; })();
      delete S.agentMock;
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      try { wb.deleteSheet(t); } catch (e) {}
      return { finalTools, grid, confirmCount, confirmNote, confirmText, finalText, modeText: mb ? mb.textContent : '', cleared: !S.agentMock };
    })()""")
    try:
        d42_tools = [json.loads(x) for x in (r.get("finalTools") or [])]
    except Exception:
        d42_tools = []
    check(r.get("modeText") == "自主", f"d42：权限档为自主: {r.get('modeText')}")
    check(len(d42_tools) == 3 and all("error" not in x for x in d42_tools), f"d42：三步工具调用依次执行且无 error: {d42_tools}")
    t1_42 = {k: v for k, v in (d42_tools[0] if len(d42_tools) > 0 else {}).items() if k != "_hint"}
    check(t1_42 == {"sheet": "移动验收", "source": "C:C", "range": "A:A", "by": "cols", "movedCells": 4, "undoable": True},
          f"d42：第1步 move-region 整列移动回执: {d42_tools[:1]}")
    t2_42 = {k: v for k, v in (d42_tools[1] if len(d42_tools) > 1 else {}).items() if k != "_hint"}
    check(t2_42 == {"sheet": "移动验收", "range": "B2:B3", "op": "insert", "direction": "down", "shiftedCells": 1, "rowsAdded": 2, "undoable": True},
          f"d42：第2步 shift-range insert 回执: {d42_tools[1:2]}")
    t3_42 = {k: v for k, v in (d42_tools[2] if len(d42_tools) > 2 else {}).items() if k != "_hint"}
    check(t3_42 == {"sheet": "移动验收", "range": "C2:C3", "op": "delete", "direction": "up", "discardedTotal": 2, "discarded": ["C2=12345", "C3=250000"], "shiftedCells": 1, "undoable": True},
          f"d42：第3步 shift-range delete 回执: {d42_tools[2:3]}")
    check(r.get("confirmCount") == 1 and "2 个有内容的单元格会丢掉" in str(r.get("confirmText") or "")
          and "C2=12345、C3=250000" in str(r.get("confirmText") or "") and "执行后可撤销" in str(r.get("confirmText") or ""),
          f"d42：只有删除单元格弹确认卡: count={r.get('confirmCount')} note={r.get('confirmNote')}")
    check(r.get("confirmNote") == "被挤出去的 2 个有内容的单元格会丢掉：C2=12345、C3=250000（可撤销）", f"d42：删除确认卡附注: {r.get('confirmNote')}")
    check(r.get("grid") == [
        ['"note"', '"item"', '"amount"'],
        ['"n1"', "∅", '8000'],
        ['"n2"', "∅", "∅"],
        ['"n3"', '"甲"', "∅"],
        ["∅", '"乙"', "∅"],
        ["∅", '"丙"', "∅"],
    ], f"d42：三步后的结果: {r.get('grid')}")

    # 15.7d44 move 的碰撞拒绝和覆盖预览
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('移动验收', 40, 8);
      t.getRange(0, 0, 4, 5).setValues([
        ['item', 'amount', 'note', null, 'tgt'],
        ['甲', 12345, 'n1', null, 'old1'],
        ['乙', 250000, 'n2', null, 'old2'],
        ['丙', 8000, 'n3', null, null],
      ]);
      wb.setActiveSheet(t);
      await new Promise(r => setTimeout(r, 300));
      const gridOf = (h, w) => t.getRange(0, 0, h, w).getCellDatas().map(row => row.map(x => x ? (x.f ? '=' + String(x.f).replace(/^=/, '') : JSON.stringify(x.v ?? null)) : '∅'));
      const initial = gridOf(4, 5);
      const rounds = [];
      S.agentMock = async (opts) => {
        const msgs = opts.messages || [];
        let lastUser = -1;
        for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { lastUser = i; break; }
        const tools = msgs.slice(lastUser + 1).filter(m => m.role === 'tool');
        rounds.push(tools.map(m => String(m.content || '')));
        const n = tools.length;
        const call = (id, params) => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
          id, type: 'function', function: { name: 'task', arguments: JSON.stringify({ task: 'move-region', params }) }
        }] } }] });
        if (n === 0) return call('call_1', { sheet: '移动验收', source: 'C2:C3', target: 'E2:E3' });
        if (n < 3) return call('call_' + (n + 1), { sheet: '移动验收', source: 'C2:C3', target: 'E2:E3', overwrite: true });
        return { choices: [{ message: { role: 'assistant', content: '已把 C2:C3 移到 E2:E3。' } }] };
      };
      if (!document.querySelector('.agent-sidebar')) {
        document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
        await new Promise(r => setTimeout(r, 400));
      }
      const mb = document.querySelector('.agent-status-mode');
      for (let i = 0; i < 3 && mb && mb.textContent !== '自主'; i++) { mb.click(); await new Promise(r => setTimeout(r, 100)); }
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '把 C2:C3 挪到 E2:E3'); ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 120));
      document.querySelector('.agent-composer .agent-btn.primary')?.click();
      const waitFor = async (pred, tries = 200) => { for (let i = 0; i < tries && !pred(); i++) await new Promise(r => setTimeout(r, 100)); return pred(); };
      const c1 = await waitFor(() => !!document.querySelector('.agent-confirm'));
      const card1Round = rounds.length;
      const card1 = document.querySelector('.agent-confirm');
      const card1Note = card1?.querySelector('.agent-confirm-note')?.textContent || '';
      const card1Text = card1?.textContent || '';
      [...(card1?.querySelectorAll('.agent-btn') || [])].find(b => String(b.textContent || '').trim() === '取消')?.click();
      await waitFor(() => rounds.length >= 3, 100);
      await new Promise(r => setTimeout(r, 250));
      const afterCancelGrid = gridOf(4, 5);
      const c2 = await waitFor(() => !!document.querySelector('.agent-confirm'), 100);
      const card2 = document.querySelector('.agent-confirm');
      const card2Note = card2?.querySelector('.agent-confirm-note')?.textContent || '';
      const card2Text = card2?.textContent || '';
      card2?.querySelector('.agent-btn.primary')?.click();
      await waitFor(() => rounds.length >= 4, 150);
      await new Promise(r => setTimeout(r, 400));
      const finalTools = rounds.length ? rounds[rounds.length - 1] : [];
      const finalGrid = gridOf(4, 5);
      delete S.agentMock;
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      try { wb.deleteSheet(t); } catch (e) {}
      return { initial, c1: !!c1, c2: !!c2, card1Round, card1Note, card1Text, card2Note, card2Text, afterCancelGrid, finalTools, finalGrid, cleared: !S.agentMock };
    })()""")
    try:
        d44_tools = [json.loads(x) for x in (r.get("finalTools") or [])]
    except Exception:
        d44_tools = []
    err44 = "目标位置上已有 2 个有内容的格子：E2=old1、E3=old2。确认要覆盖就加 overwrite: true，或者换个位置。"
    check(len(d44_tools) >= 1 and d44_tools[0] == {"error": err44}, f"move 碰撞拒绝（未带 overwrite）: {d44_tools[:1]}")
    note_expected = "将覆盖目标位置上 2 个有内容的单元格：E2=old1、E3=old2（可撤销）"
    check(r.get("c1") is True and r.get("card1Round") == 2 and r.get("card1Note") == note_expected and "执行后可撤销" in str(r.get("card1Text") or ""),
          f"move overwrite 确认卡预览: round={r.get('card1Round')} note={r.get('card1Note')}")
    check(len(d44_tools) >= 2 and d44_tools[1] == {"cancelled": True, "reason": "用户取消"}, f"move overwrite 取消确认 tool 消息: {d44_tools[1:2]}")
    check(r.get("afterCancelGrid") == r.get("initial"), f"move overwrite 取消后数据不动: {r.get('afterCancelGrid')}")
    check(r.get("c2") is True and r.get("card2Note") == note_expected, f"move overwrite 重发再次弹卡: {r.get('c2')} / {r.get('card2Note')}")
    if len(d44_tools) >= 3:
        t44 = {k: v for k, v in d44_tools[2].items() if k != "_hint"}
        check(t44 == {"sheet": "移动验收", "source": "C2:C3", "range": "E2:E3", "by": "cells", "movedCells": 2, "overwrittenTotal": 2, "overwritten": ["E2=old1", "E3=old2"], "undoable": True},
              f"move overwrite 执行回执: {d44_tools[2]}")
    else:
        check(False, f"move overwrite 执行回执缺失: {d44_tools}")
    check(r.get("finalGrid") == [
        ['"item"', '"amount"', '"note"', "∅", '"tgt"'],
        ['"甲"', '12345', "∅", "∅", '"n1"'],
        ['"乙"', '250000', "∅", "∅", '"n2"'],
        ['"丙"', '8000', '"n3"', "∅", "∅"],
    ], f"move overwrite 执行后落点结果: {r.get('finalGrid')}")

    # 15.7d43 autofill 不弹卡；目录里有 5 条新指令
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const wb = S.api.getActiveWorkbook();
      const t = wb.create('填充验收', 40, 8);
      t.getRange(1, 1, 2, 1).setValues([[1], [2]]);
      wb.setActiveSheet(t);
      await new Promise(r => setTimeout(r, 300));
      let sysText = '';
      const rounds = [];
      S.agentMock = async (opts) => {
        const msgs = opts.messages || [];
        if (!sysText) sysText = msgs.filter(m => m.role === 'system').map(m => String(m.content || '')).join('\\n');
        let lastUser = -1;
        for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { lastUser = i; break; }
        const tools = msgs.slice(lastUser + 1).filter(m => m.role === 'tool');
        rounds.push(tools.map(m => String(m.content || '')));
        if (tools.length === 0) {
          return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
            id: 'call_1', type: 'function',
            function: { name: 'task', arguments: JSON.stringify({ task: 'autofill-range', params: { sheet: '填充验收', source: 'B2:B3', target: 'B2:B6' } }) }
          }] } }] };
        }
        return { choices: [{ message: { role: 'assistant', content: '已按规律填好。' } }] };
      };
      if (!document.querySelector('.agent-sidebar')) {
        document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
        await new Promise(r => setTimeout(r, 400));
      }
      const mb = document.querySelector('.agent-status-mode');
      for (let i = 0; i < 3 && mb && mb.textContent !== '自主'; i++) { mb.click(); await new Promise(r => setTimeout(r, 100)); }
      const ta = document.querySelector('.agent-inputbox textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '按 B2:B3 的规律填到 B6'); ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 120));
      document.querySelector('.agent-composer .agent-btn.primary')?.click();
      let confirmSeen = false;
      for (let i = 0; i < 200 && rounds.length < 2; i++) {
        if (document.querySelector('.agent-confirm')) confirmSeen = true;
        await new Promise(r => setTimeout(r, 100));
      }
      await new Promise(r => setTimeout(r, 400));
      const finalTools = rounds.length ? rounds[rounds.length - 1] : [];
      const vals = t.getRange(1, 1, 5, 1).getCellDatas().map(row => row.map(x => x ? JSON.stringify(x.v ?? null) : '∅'));
      const catCounts = {};
      for (const id of ['clear-range', 'copy-range', 'move-region', 'shift-range', 'autofill-range']) {
        catCounts[id] = (sysText.split('- ' + id + '（').length - 1) + (sysText.split('- ' + id + ' (').length - 1);
      }
      const catHas = !!sysText && sysText.includes('autofill-range');
      delete S.agentMock;
      document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      try { wb.deleteSheet(t); } catch (e) {}
      return { finalTools, vals, confirmSeen, catCounts, catHas, modeText: mb ? mb.textContent : '', cleared: !S.agentMock };
    })()""")
    try:
        d43_tools = [json.loads(x) for x in (r.get("finalTools") or [])]
    except Exception:
        d43_tools = []
    check(r.get("catHas") and all(int(v) == 1 for v in (r.get("catCounts") or {}).values()) and len(r.get("catCounts") or {}) == 5,
          f"autofill：目录文本含 5 条新指令各 1 次: {r.get('catCounts')}")
    t43 = {k: v for k, v in (d43_tools[0] if d43_tools else {}).items() if k != "_hint"}
    check(t43 == {"sheet": "填充验收", "source": "B2:B3", "range": "B2:B6", "applyType": "series", "filledCells": 3, "undoable": True},
          f"autofill：回执: {d43_tools[:1]}")
    check(r.get("vals") == [["1"], ["2"], ["3"], ["4"], ["5"]], f"autofill：B2:B6 = 1 2 3 4 5: {r.get('vals')}")
    check(r.get("confirmSeen") is False, f"autofill：全程 0 张卡: {r.get('confirmSeen')}")

    # 7. 截图供人工/子代理检查网格
    shot = send("Page.captureScreenshot", {"format": "png"})
    import base64
    with open("/tmp/sheetpi-e2e.png", "wb") as f:
        f.write(base64.b64decode(shot["data"]))
    print("screenshot: /tmp/sheetpi-e2e.png")

    print(f"\n结果: {len(ok)} ok, {len(fail)} FAIL")
    sys.exit(1 if fail else 0)
finally:
    chrome.terminate()
    try:
        chrome.wait(timeout=5)
    except subprocess.TimeoutExpired:
        chrome.kill(); chrome.wait()
    # 只删本次自己建的浏览器配置目录（异常退出也走这里）；调试时 SHEETPI_KEEP_PROFILE=1 保留
    if not os.environ.get("SHEETPI_KEEP_PROFILE"):
        shutil.rmtree(profile, ignore_errors=True)
