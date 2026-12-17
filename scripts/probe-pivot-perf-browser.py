#!/usr/bin/env python3
"""PV2-2 性能探针（浏览器侧）：12 万格源上 refreshPivot 链路三段的实测——
readPivotSourceGrid（Univer 读源）→ renderPivotFromGrid（compute+render 纯函数）→ writePivotRenderToSheet（Univer 写表）。
蓝本 §7.2 / R20：刷新预算 ≤2s；纯函数段已由 scripts/probe-pivot-perf-node.ts 复核。
用法：SHEETPI_URL=http://localhost:5188/ /usr/bin/python3 scripts/probe-pivot-perf-browser.py
  （dev server 需已启动；本脚本只连 CDP，不own dev server 生命周期）
"""
import json, os, socket, sys, time, urllib.request
from websocket import create_connection

URL = os.environ.get("SHEETPI_URL", "http://localhost:5188/")

_sock = socket.socket()
_sock.bind(("127.0.0.1", 0))
port = _sock.getsockname()[1]
_sock.close()
chrome = None
try:
    import subprocess, tempfile
    profile = tempfile.mkdtemp(prefix="sheetpi-perf-")
    chrome = subprocess.Popen([
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "--headless=new", "--no-sandbox", "--disable-gpu", "--mute-audio",
        "--window-size=1440,900", f"--remote-debugging-port={port}",
        "--no-first-run", f"--user-data-dir={profile}", "about:blank",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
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
    ws = create_connection(ws_url, timeout=60)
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
        r = send("Runtime.evaluate", {"expression": expr, "awaitPromise": await_promise, "returnByValue": True})
        if r.get("exceptionDetails"):
            raise RuntimeError(json.dumps(r["exceptionDetails"], ensure_ascii=False)[:2000])
        return r["result"].get("value")

    send("Page.enable")
    send("Page.navigate", {"url": URL})
    ready = False
    for _ in range(60):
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

    r = evalexpr(r"""(async () => {
      const S = window.__SHEETPI__;
      const ROWS = 30000;
      let seed = 20261216;
      const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
      const regions = ['华东', '华北', '华南'], products = ['产品A', '产品B', '产品C', '产品D'], quarters = ['Q1', 'Q2', 'Q3', 'Q4'];
      // 直接以快照载入 30001 行 × 4 列源表（避免逐格 setValues 与新表默认 1000 行的边界）
      const cellData = { 0: { 0: { v: '区域' }, 1: { v: '产品' }, 2: { v: '季度' }, 3: { v: '销售额' } } };
      for (let i = 1; i <= ROWS; i++) {
        cellData[String(i)] = {
          0: { v: regions[Math.floor(rnd() * 3)] },
          1: { v: products[Math.floor(rnd() * 4)] },
          2: { v: quarters[Math.floor(rnd() * 4)] },
          3: { v: 100 + Math.floor(rnd() * 9900) },
        };
      }
      await S.loadSnapshot({ sheets: [
        { id: 'sheet-perf-src', name: '性能源数据', rowCount: ROWS + 50, columnCount: 8, cellData },
        { id: 'sheet-perf-out', name: '性能输出', rowCount: 300, columnCount: 16, cellData: {} },
      ] }, 'perf-probe.xlsx', null);
      await new Promise(r => setTimeout(r, 1500));
      const wb = S.api.getActiveWorkbook();
      const src = wb.getSheetByName('性能源数据');
      const out = wb.getSheetByName('性能输出');
      const { readPivotSourceGrid, writePivotRenderToSheet } = await import('/src/pivot/pivotStore.ts');
      const { renderPivotFromGrid } = await import('/src/pivot/render.ts');
      const spec = {
        name: 'PerfProbe', source: { sheet: '性能源数据', ref: `A1:D${ROWS + 1}` }, host: { sheet: '性能输出', cell: 'A1' },
        filters: [], rows: ['区域'], cols: ['季度'],
        values: [{ field: '销售额', agg: 'sum', caption: '求和项:销售额' }],
        layout: 'compact', rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
      };
      // 预热一次（模块加载 + JIT）
      const grid0 = readPivotSourceGrid(wb, spec.source, 'zh-CN');
      const warm = renderPivotFromGrid(spec, grid0, { lang: 'zh-CN' });
      writePivotRenderToSheet(out, 0, 0, warm.render);
      await new Promise(r => setTimeout(r, 300));
      const runs = [];
      for (let k = 0; k < 5; k++) {
        const t0 = performance.now();
        const grid = readPivotSourceGrid(wb, spec.source, 'zh-CN');
        const t1 = performance.now();
        const { render } = renderPivotFromGrid(spec, grid, { lang: 'zh-CN' });
        const t2 = performance.now();
        writePivotRenderToSheet(out, 0, 0, render);
        const t3 = performance.now();
        runs.push({ read: +(t1 - t0).toFixed(1), computeRender: +(t2 - t1).toFixed(1), write: +(t3 - t2).toFixed(1), total: +(t3 - t0).toFixed(1) });
        await new Promise(r => setTimeout(r, 120));
      }
      const pick = (key) => runs.map((x) => x[key]);
      const stat = (arr) => ({ min: Math.min(...arr), med: [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)], max: Math.max(...arr) });
      return {
        cellCount: (ROWS + 1) * 4,
        renderDims: `${warm.render.rows}x${warm.render.cols}`,
        read: stat(pick('read')), computeRender: stat(pick('computeRender')), write: stat(pick('write')), total: stat(pick('total')),
        runs,
      };
    })()""")
    print(json.dumps(r, ensure_ascii=False, indent=1))
finally:
    if chrome is not None:
        chrome.terminate()
