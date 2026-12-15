#!/usr/bin/env python3
# 字符转文字（数字 → 文本存储）浏览器集成回归：引擎写入 → num2text 通道 → 存储 / 回执 / 保存回读 / 撤销。
# 全部使用自造数据。运行前先起 dev server（VITE_SHEETPI_TEST_HOOKS=1 pnpm dev，端口 5188），
# 然后：/usr/bin/python3 scripts/test-char2text-browser.py   （或 .venv/bin/python3，只需 websocket-client）
import json, os, socket, subprocess, sys, tempfile, time, urllib.request
from websocket import create_connection

URL = os.environ.get("SHEETPI_URL", "http://localhost:5188/")

_sock = socket.socket(); _sock.bind(("127.0.0.1", 0)); port = _sock.getsockname()[1]; _sock.close()
profile = tempfile.mkdtemp(prefix="sheetpi-char2text-")
chrome = subprocess.Popen([
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "--headless=new", "--no-sandbox", "--disable-gpu", "--mute-audio",
    "--window-size=1440,900", f"--remote-debugging-port={port}",
    "--no-first-run", f"--user-data-dir={profile}", "about:blank",
], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    info = None
    for _ in range(30):
        time.sleep(0.5)
        try:
            info = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json")); break
        except Exception: pass
    if not info: raise RuntimeError("Chrome 调试端口未就绪")
    ws_url = next(t["webSocketDebuggerUrl"] for t in info if t["type"] == "page")
    ws = create_connection(ws_url, timeout=60); state = {"mid": 0}

    def send(method, params=None):
        state["mid"] += 1
        ws.send(json.dumps({"id": state["mid"], "method": method, "params": params or {}}))
        while True:
            msg = json.loads(ws.recv())
            if msg.get("id") == state["mid"]:
                if "error" in msg: raise RuntimeError(f"{method}: {msg['error']}")
                return msg["result"]

    def evalexpr(expr):
        r = send("Runtime.evaluate", {"expression": expr, "awaitPromise": True, "returnByValue": True})
        if r.get("exceptionDetails"):
            raise RuntimeError(json.dumps(r["exceptionDetails"], ensure_ascii=False)[:3000])
        return r["result"].get("value")

    send("Page.enable")
    send("Page.navigate", {"url": URL})
    ready = False
    for _ in range(300):
        time.sleep(0.5)
        try:
            if evalexpr("typeof window.__SHEETPI__ === 'object' && !!window.__SHEETPI__.api"):
                ready = True; break
        except Exception: pass
    if not ready:
        print("页面未就绪（__SHEETPI__ 未出现，URL=" + URL + "）")
        sys.exit(2)

    ok, fail = [], []
    def check(cond, msg):
        (ok if cond else fail).append(msg)
        print(("ok: " if cond else "FAIL: ") + msg)

    # ---- 自造混合数据集：A1:A20 数字（干净两位小数 / 一位小数 / 整数 / 浮点尾数 / 长整数），
    # B1 公式，C1 日期格式数字。数据全部自造，不使用任何真实业务数据。
    setup = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      const sheet = S.api.getActiveWorkbook().getActiveSheet();
      const nums = [1234.56, 9876.5, 4321.09, 8765.43, 5555555.55, 77777.77, 8888888.88,
                    66666.66, 123, 0.005, 0.1 + 0.2, 13800138000, 1234567890123456,
                    999.5, 12, 0, -7, 45678.9, 1000000, 3.14];
      const m = nums.map((v) => [v]);
      sheet.getRange(0, 0, 20, 1).setValues(m);
      sheet.getRange(0, 1).setFormula("=A1*2");
      sheet.getRange(0, 2).setValue(46000);
      sheet.getRange(0, 2).setNumberFormat("yyyy-mm-dd");
      await new Promise((r) => setTimeout(r, 400));
      return { expected: nums.map((v) => String(v)) };
    })()""")
    expected = setup["expected"]

    # ---- 1) 任务通道：task/data_op num2text 对 A1:C20（含公式列与日期格列，验证跳过）----
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      return await S.agentRun("data_op", { action: "num2text", sheet: S.api.getActiveWorkbook().getActiveSheet().getSheetName(), range: "A1:C20" });
    })()""")
    print("回执:", json.dumps(r, ensure_ascii=False)[:300])
    check(r.get("converted") == 20, f"任务通道：转换 20 格（实际 {r.get('converted')}）")
    check(r.get("skippedFormulas") == 1, f"任务通道：跳过公式格 1（实际 {r.get('skippedFormulas')}）")
    check(r.get("skippedDates") == 1, f"任务通道：跳过日期格式格 1（实际 {r.get('skippedDates')}）")
    check(r.get("range") == "A1:C20" and r.get("undoable") == True, f"任务通道：回执带范围与可撤销（{r.get('range')} / {r.get('undoable')}）")

    # ---- 2) 存储验证：A 列全部 FORCE_STRING 文本且面值精确；B1 公式还在；C1 还是数字 ----
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const snap = await S.getSnapshot();
      const cd = (Array.isArray(snap.sheets) ? snap.sheets[0] : Object.values(snap.sheets)[0]).cellData;
      const col = [];
      for (let i = 0; i < 20; i++) { const c = cd?.[i]?.[0]; col.push(c ? { v: c.v, t: c.t ?? null } : null); }
      const b1 = cd?.[0]?.[1] ?? null, c1 = cd?.[0]?.[2] ?? null;
      return { col, b1: { f: b1?.f ?? null, v: b1?.v ?? null }, c1: { v: c1?.v ?? null, t: c1?.t ?? null } };
    })()""")
    bad = [i for i, c in enumerate(r["col"]) if not (c and c.get("t") == 4 and isinstance(c.get("v"), str))]
    check(not bad, f"存储：A 列 20 格全部文本存储（FORCE_STRING，异常 {bad[:5]}）")
    vals = [c["v"] for c in r["col"] if c]
    check(vals == expected, f"存储：文本面值逐格精确（首差 {next((i for i,(a,b) in enumerate(zip(vals, expected)) if a != b), None)}）")
    check(r["b1"]["f"] == "=A1*2", f"公式格：公式保留（{r['b1']['f']}）")
    check(r["c1"]["v"] == 46000 and r["c1"]["t"] == 2, f"日期格式格：数字原样（{r['c1']}）")

    # ---- 3) 保存回读：snapshotToXlsx → xlsxToSnapshot，A 列到 Excel 里仍是字符串（绿三角语义）----
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const snap = await S.getSnapshot();
      const conv = await import('/src/convert.ts');
      const buf = await conv.snapshotToXlsx(snap);
      const snap2 = await conv.xlsxToSnapshot(buf);
      const cd = (Array.isArray(snap2.sheets) ? snap2.sheets[0] : Object.values(snap2.sheets)[0]).cellData;
      const col = [];
      for (let i = 0; i < 20; i++) { const c = cd?.[i]?.[0]; col.push(c ? typeof c.v : "empty"); }
      return col;
    })()""")
    check(all(t == "string" for t in r), f"保存回读：A 列 Excel 视角全为文本（{set(r)}）")

    # ---- 4) 撤销：agentUndo 后 A 列回到数字 ----
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      S.agentUndo();
      await new Promise((r2) => setTimeout(r2, 400));
      const snap = await S.getSnapshot();
      const cd = (Array.isArray(snap.sheets) ? snap.sheets[0] : Object.values(snap.sheets)[0]).cellData;
      const a1 = cd?.[0]?.[0] ?? null;
      return { typeofA1: a1 ? typeof a1.v : "empty", v: a1?.v ?? null };
    })()""")
    check(r.get("typeofA1") == "number" and r.get("v") == 1234.56, f"撤销：A1 回到数字（{r}）")

    # ---- 5) asText 数字语义：range_op write 带 asText:true、values 是数字 → 全部落成文本 ----
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const values = [[1234.56], [9876.5], [123]];
      const rec = await S.agentRun("range_op", { action: "write", sheet: S.api.getActiveWorkbook().getActiveSheet().getSheetName(), range: "E1:E3", values, asText: true });
      await new Promise((r2) => setTimeout(r2, 300));
      const snap = await S.getSnapshot();
      const cd = (Array.isArray(snap.sheets) ? snap.sheets[0] : Object.values(snap.sheets)[0]).cellData;
      const col = [];
      for (let i = 0; i < 3; i++) { const c = cd?.[i]?.[4]; col.push(c ? { v: c.v, t: c.t ?? null } : null); }
      return { rec, col };
    })()""")
    check(all(c and c.get("t") == 4 and c.get("v") == str(v) for c, v in zip(r["col"], [1234.56, 9876.5, 123])),
          f"asText：数字也落成文本（{json.dumps(r['col'], ensure_ascii=False)}）")

    # ---- 6) 引擎基线（理解校验，非产品断言）：字符串原样 setValues 时干净数字串被引擎转回数字 ----
    r = evalexpr("""(async () => {
      const S = window.__SHEETPI__;
      const sheet = S.api.getActiveWorkbook().getActiveSheet();
      sheet.getRange(0, 5, 2, 1).setValues([["1234.56"], ["5555555.5500000001"]]);
      await new Promise((r2) => setTimeout(r2, 300));
      const snap = await S.getSnapshot();
      const cd = (Array.isArray(snap.sheets) ? snap.sheets[0] : Object.values(snap.sheets)[0]).cellData;
      return [cd?.[0]?.[5] ?? null, cd?.[1]?.[5] ?? null].map((c) => (c ? { typeof: typeof c.v, t: c.t ?? null } : null));
    })()""")
    check(r[0] and r[0]["typeof"] == "number", "基线：干净数字串被引擎识别回数字（根因复现面）")
    check(r[1] and r[1]["t"] == 4, "基线：17 位有效数字长尾串留成文本（根因复现面）")

    print(f"\n===== 字符转文字浏览器回归：{len(ok)} 项通过，{len(fail)} 项失败 =====")
    if fail: sys.exit(1)
finally:
    try: chrome.kill()
    except Exception: pass
