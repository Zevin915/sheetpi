#!/usr/bin/env python3
"""AI 伴随探针（真实鼠标）：悬停识别 → 浮条 → 点建议 → 侧栏投递；单元格命中校准（滚动 /
非整像素滚动 / 改行高列宽 / 隐藏行列 / 冻结 / 缩放 80% 与 150%，对照 Univer 自己的命中链，
缩放另加真实点击对照）；抑制条件；设置开关；冷却分档；页面；对比度；Esc；轮询不常驻证明。

要点：
- 只用 audit-tools/probes/harness.py 起浏览器（静音）。绝不打开语音面板。
- 悬停一律 CDP Input.dispatchMouseEvent 发真实鼠标移动（合成的 dispatchEvent 不经过
  elementFromPoint，测不了悬停）。
- 假模型：window.__SHEETPI__.agentMock = async () => ({choices:[{message:{...}}]})，并在里面数请求。
- 探针体必须 return。

用法：
    .venv/bin/python3 audit-tools/probes/companion_probe.py                  # 全部
    PROBE_ONLY=01_图表,06_校准_滚动与隐藏 .venv/bin/python3 ...              # 只跑部分
输出：PROBE_OUT（建议 audit-tools/evidence/results/companion/）
"""
import json, sys, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from harness import probe, run, js, URL, PROBES  # noqa: E402


# ---------- Python 侧工具 ----------

def move(send, x, y):
    """真实鼠标移动：三段式，最终锚定在 (x, y)。"""
    send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": int(x), "y": int(y)})
    time.sleep(0.07)
    send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": int(x) + 1, "y": int(y)})
    time.sleep(0.05)
    send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": int(x), "y": int(y)})
    time.sleep(0.15)


def dwell(send, x, y, seconds):
    move(send, x, y)
    time.sleep(seconds)


def click(send, x, y):
    send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": int(x), "y": int(y)})
    time.sleep(0.1)
    send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": int(x), "y": int(y), "button": "left", "clickCount": 1, "buttons": 1})
    time.sleep(0.06)
    send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": int(x), "y": int(y), "button": "left", "clickCount": 1, "buttons": 0})
    time.sleep(0.15)


def right_click(send, x, y):
    send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": int(x), "y": int(y)})
    time.sleep(0.1)
    for typ, b in (("mousePressed", 2), ("mouseReleased", 0)):
        send("Input.dispatchMouseEvent", {"type": typ, "x": int(x), "y": int(y), "button": "right", "clickCount": 1, "buttons": b})
        time.sleep(0.06)


def wheel(send, x, y, dy):
    send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": int(x), "y": int(y), "deltaX": 0, "deltaY": dy})


def press_escape(send):
    send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27, "nativeVirtualKeyCode": 27})
    time.sleep(0.05)
    send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27, "nativeVirtualKeyCode": 27})
    time.sleep(0.1)


def reload(send, ev, timeout=40):
    # 应用对未保存修改挂了 beforeunload 确认，会让 Page.navigate 卡死（CDP 等不到响应，
    # 之后整个会话全部超时）。在【下一次】文档加载的最前面注册一个捕获监听把它拦掉
    # （addScriptToEvaluateOnNewDocument 对之后的导航持续生效，比应用自己的注册更早）。
    if not getattr(reload, "_armed", False):
        try:
            send("Page.addScriptToEvaluateOnNewDocument", {"source": "window.addEventListener('beforeunload', function (e) { e.stopImmediatePropagation(); }, true);"})
            reload._armed = True
        except Exception:
            pass
    send("Page.navigate", {"url": URL})
    # headless 窗口可能被其它应用遮挡导致 document.hidden=true（伴随浮条会因此不出现），
    # 导航后把页面带到前台；dwell 前若再被遮挡也依赖这里的重置
    try:
        send("Page.bringToFront")
    except Exception:
        pass
    deadline = time.time() + timeout
    stubbed = False
    while time.time() < deadline:
        time.sleep(0.5)
        try:
            ok = ev("typeof window.__SHEETPI__==='object' && !!window.__SHEETPI__.api && typeof window.__SHEETPI__.runTask==='function' && !!document.querySelector('#univer-container canvas')")
            if ok:
                time.sleep(1.2)
                if not stubbed:
                    # headless 窗口被其它应用遮挡时 macOS 会把页面标成 hidden（探针环境的假象，
                    # 不代表真实用户的“页面不可见”）；这里把它固定成 false，保证悬停场景可测
                    ev("Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); true")
                    stubbed = True
                time.sleep(0.3)
                return True
        except Exception:
            pass
    return False


def set_prefs(trigger, tell_ai=True):
    return js(f"""
(() => {{
  const raw = JSON.parse(localStorage.getItem('sheetpi.ai.prefs.v1') || '{{}}');
  raw.companion = {{ trigger: {json.dumps(trigger)}, objects: {{ chart: true, image: true, page: true, range: true, header: true, button: true }}, tellAi: {str(bool(tell_ai)).lower()} }};
  localStorage.setItem('sheetpi.ai.prefs.v1', JSON.stringify(raw));
  return true;
}})()
""")


def click_chip(send, ev, label):
    """点浮条上的某个建议按钮，返回是否找到。"""
    pos = ev(js(js_helpers() + f"""
return (() => {{
  const chip = [...document.querySelectorAll('.companion-strip button')].find((b) => b.textContent.trim() === {json.dumps(label)});
  if (!chip) return null;
  const r = chip.getBoundingClientRect();
  return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }};
}})();
"""))
    if not pos:
        return False
    click(send, pos["x"], pos["y"])
    return True


# ---------- 探针里共用的 JS 片段（PRELUDE 之后拼接） ----------

_H = r"""
const canvasInfo = () => {
  const r = [...document.querySelectorAll('#univer-container canvas')].map((c) => c.getBoundingClientRect())
    .filter((r) => r.width > 100 && r.height > 100).sort((a, b) => b.width * b.height - a.width * a.height)[0];
  return r ? { l: r.left, t: r.top, w: r.width, h: r.height } : null;
};
const stripState = () => {
  const el = document.querySelector('.companion-strip');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    kind: el.dataset.kind || null,
    expanded: el.classList.contains('companion-expanded'),
    chips: [...el.querySelectorAll('.companion-chip')].map((b) => b.textContent.trim()),
    muteText: el.querySelector('.companion-mute')?.textContent.trim() ?? null,
    closeLabel: el.querySelector('.companion-close')?.getAttribute('aria-label') ?? null,
    fontSize: parseFloat(getComputedStyle(el).fontSize),
    rect: { x: r.x, y: r.y, w: r.width, h: r.height },
    helpTitle: el.querySelector('.companion-help-title')?.textContent?.trim() ?? null,
    helpText: el.querySelector('.companion-help-detail')?.textContent?.trim() ?? null,
  };
};
const armMock = (hangMs = 40) => {
  window.__requests = [];
  window.__SHEETPI__.agentMock = async (req) => {
    window.__requests.push({ at: Date.now(), messages: JSON.parse(JSON.stringify(req.messages || [])) });
    await new Promise((r) => setTimeout(r, hangMs));
    return { choices: [{ message: { role: 'assistant', content: '好的，已收到。' } }] };
  };
  return true;
};
const reqCount = () => (window.__requests || []).length;
const fixture = async (opts = {}) => {
  const cells = {};
  cells[0] = { 0: { v: '编号', t: 1 }, 1: { v: '名称', t: 1 }, 2: { v: '金额', t: 1 }, 3: { v: '备注', t: 1 } };
  for (let r = 1; r < 30; r++) {
    cells[r] = { 0: { v: r, t: 2 }, 1: { v: '项目' + r, t: 1 }, 2: { v: r * 100, t: 2 }, 3: { v: '备注' + r, t: 1 } };
  }
  const snap = mk(cells, opts.name || '伴随探针.xlsx');
  if (opts.images) snap.__images = opts.images;
  await S.loadSnapshot(snap, (opts.name || '伴随探针') + '.xlsx', null);
  await sleep(900);
  return api.getActiveWorkbook().getActiveSheet();
};
const cellPoint = (row, col) => {
  const c = canvasInfo();
  return { x: c.l + 46 + 88 * col + 44, y: c.t + 20 + 24 * row + 12 };
};
const closeSidebarIfAny = async () => {
  const sb = document.querySelector('.agent-sidebar');
  if (!sb) return true;
  const btn = [...sb.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.title || '').includes('关闭'));
  if (btn) { btn.click(); await sleep(300); }
  return !document.querySelector('.agent-sidebar');
};
const resetCompanion = () => { try { S.companion.reset(); } catch (e) {} window.__requests = []; return true; };
// Univer 自己的命中链（校准对照的“真值”；与 sheets-ui getCoordByOffset 同一条链）
const makeOracle = async () => {
  const mod = await import('/node_modules/.vite/deps/@univerjs_engine-render.js');
  const wb = api.getActiveWorkbook();
  const rm = api._injector.get(mod.IRenderManagerService);
  const render = rm.getRenderUnitById(String(wb.getId()));
  const scene = render.scene;
  const sk = render.mainComponent.getSkeleton();
  return {
    zoom: sk.scaleX,
    rowHeaderWidth: sk.rowHeaderWidth,
    columnHeaderHeight: sk.columnHeaderHeight,
    at: (x, y) => {
      const c = canvasInfo();
      const vec = new mod.Vector2(x - c.l, y - c.t);
      const rel = scene.getCoordRelativeToViewport(vec);
      const scrollXY = scene.getScrollXYInfoByViewport(rel);
      const anc = scene.getAncestorScale();
      const hit = sk.getCellIndexByOffset(rel.x, rel.y, anc.scaleX, anc.scaleY, scrollXY);
      return { row: hit.row, col: hit.column };
    },
  };
};
// 我的 cellAt（屏幕坐标）对照 Univer 命中链；随机点落在画布里、避开标题条与底部
const comparePoints = async (n, label) => {
  const oracle = await makeOracle();
  const c = canvasInfo();
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  // 采样避开标题条：标题条在屏幕上占 rowHeaderWidth*zoom / columnHeaderHeight*zoom（骨架给的是表内像素）
  const mX = oracle.rowHeaderWidth * oracle.zoom + 6;
  const mY = oracle.columnHeaderHeight * oracle.zoom + 6;
  const pts = [];
  for (let i = 0; i < n; i++) {
    pts.push({ x: c.l + mX + rnd() * (c.w - mX - 40), y: c.t + mY + rnd() * (c.h - mY - 70) });
  }
  const mine = pts.map((p) => S.companion.cellAt(p.x, p.y));
  const theirs = [];
  for (const p of pts) theirs.push(oracle.at(p.x, p.y));
  const bad = [];
  pts.forEach((p, i) => {
    const a = mine[i], b = theirs[i];
    const same = a && b ? (a.row === b.row && a.col === b.col) : (!a && !(b && b.row >= 0 && b.col >= 0));
    if (!same) bad.push({ off: { x: Math.round(p.x - c.l), y: Math.round(p.y - c.t) }, mine: a, theirs: b });
  });
  return { label, n: pts.length, match: pts.length - bad.length, zoom: oracle.zoom, rowHeaderWidth: oracle.rowHeaderWidth, mismatches: bad.slice(0, 6) };
};
"""


def js_helpers():
    return _H


def evq(ev, expr):
    """求值一个 JS 表达式并返回它的值（裸表达式补 return；js() 的主体是 async IIFE）。"""
    return ev(js(f"return ({expr});"))


# ---------------------------------------------------------------- 各场景


@probe("01_图表悬停与建议")
def _(send, ev):
    if not reload(send, ev):
        return {"error": "reload 失败"}
    ev(js(_H + "await fixture(); armMock(); resetCompanion(); await closeSidebarIfAny();"
             "await S.runTask('chart-create', { range: 'A1:D11', kind: 'bar', title: '销售趋势' }); await sleep(900); true"))
    box = evq(ev, "(() => { const b = document.querySelector('.chart-box[data-chart-id]'); if (!b) return null; const r = b.getBoundingClientRect(); return { id: b.dataset.chartId, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()")
    if not box:
        return {"error": "没有 .chart-box[data-chart-id]（data 属性接线失败）", "charts": ev(js("return S.charts();"))}
    dwell(send, box["x"], box["y"], 1.0)
    after1s = ev(js(_H + "return stripState();"))
    time.sleep(1.5)
    after2_5s = ev(js(_H + "return stripState();"))
    c = ev(js(_H + "const x = canvasInfo(); return { x: x.l + 46 + 88 * 8 + 44, y: x.t + 20 + 24 * 22 + 12 };"))
    move(send, c["x"], c["y"])
    time.sleep(0.7)
    after_move = ev(js(_H + "return stripState();"))
    return {"chartId": box["id"], "after1s": after1s, "after2_5s": after2_5s, "afterMove": after_move,
            "pass": bool(after1s is None and after2_5s and after2_5s["kind"] == "chart"
                         and after2_5s["chips"] == ["解读这张图", "改标题或样式", "加入对话"]
                         and after2_5s["muteText"] == "不再提示" and after2_5s["closeLabel"] == "关闭"
                         and after2_5s["fontSize"] >= 12 and after_move is None)}


@probe("02_图表解读发送")
def _(send, ev):
    if not reload(send, ev):
        return {"error": "reload 失败"}
    ev(js(_H + "await fixture(); armMock(); resetCompanion(); await closeSidebarIfAny();"
             "await S.runTask('chart-create', { range: 'A1:D11', kind: 'bar', title: '销售趋势' }); await sleep(900); true"))
    box = evq(ev, "(() => { const b = document.querySelector('.chart-box[data-chart-id]'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()")
    dwell(send, box["x"], box["y"], 2.4)
    st = ev(js(_H + "return stripState();"))
    if not st or st.get("kind") != "chart":
        return {"error": "浮条没出现", "st": st}
    if not click_chip(send, ev, "解读这张图"):
        return {"error": "没有解读这张图芯片", "chips": st["chips"]}
    time.sleep(1.8)
    out = ev(js(_H + """
const user = (window.__requests[0] && window.__requests[0].messages || []).find((m) => m.role === 'user');
const text = typeof (user && user.content) === 'string' ? user.content : ((user && user.content) || []).map((p) => p.text || '').join('');
return {
  requestCount: reqCount(),
  sidebarOpen: !!document.querySelector('.agent-sidebar'),
  userText: String(text || '').slice(0, 500),
  cooldownKeys: S.companion.cooldown(),
};
"""))
    text = out.get("userText", "")
    out["hasRef"] = "@销售趋势" in text
    out["hasFocus"] = "鼠标最近停留=" in text
    out["cooldownHasChart"] = any(k.startswith("chart:") for k in out.get("cooldownKeys", []))
    out["pass"] = (out.get("requestCount") == 1 and out.get("sidebarOpen") and out.get("hasRef") and out.get("hasFocus"))
    # 收尾导航：清掉发送后的侧栏/会话状态，避免拖累同会话里的下一个探针
    reload(send, ev)
    out["userText"] = text[:300]
    return out


@probe("03_加入对话")
def _(send, ev):
    if not reload(send, ev):
        return {"error": "reload 失败"}
    ev(js(_H + "await fixture(); armMock(); resetCompanion(); await closeSidebarIfAny();"
             "await S.runTask('chart-create', { range: 'A1:D11', kind: 'bar', title: '销售趋势' }); await sleep(900); true"))
    box = evq(ev, "(() => { const b = document.querySelector('.chart-box[data-chart-id]'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()")
    dwell(send, box["x"], box["y"], 2.4)
    st = ev(js(_H + "return stripState();"))
    if not st or st.get("kind") != "chart":
        return {"error": "浮条没出现", "st": st}
    if not click_chip(send, ev, "加入对话"):
        return {"error": "没有加入对话芯片"}
    time.sleep(1.2)
    out = ev(js(_H + """
return {
  requestCount: reqCount(),
  sidebarOpen: !!document.querySelector('.agent-sidebar'),
  input: document.querySelector('.agent-sidebar textarea') ? document.querySelector('.agent-sidebar textarea').value : null,
};
"""))
    out["hasToken"] = "@销售趋势" in (out.get("input") or "")
    out["pass"] = out.get("requestCount") == 0 and out.get("sidebarOpen") and out.get("hasToken")
    return out


@probe("04_功能按钮不调模型")
def _(send, ev):
    if not reload(send, ev):
        return {"error": "reload 失败"}
    ev(js(_H + "await fixture(); armMock(); resetCompanion(); await closeSidebarIfAny(); true"))
    # 找一个可见、有名字、有帮助条目的功能按钮
    btn = ev(js("""
return (() => {
  const cands = ['汇总表：', '查找：', '筛选：', '格式刷：', '文本转数值：', '日期提取：', '管理工作表：'];
  for (const t of cands) {
    const b = [...document.querySelectorAll('button[title]')].find((x) => x.title.startsWith(t) && x.getBoundingClientRect().width > 0);
    if (b) { const r = b.getBoundingClientRect(); return { title: b.title, x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
  }
  return null;
})()
"""))
    if not btn:
        return {"error": "没有找到可用的功能按钮"}
    dwell(send, btn["x"], btn["y"], 2.4)
    st = ev(js(_H + "return stripState();"))
    if not st or st.get("kind") != "button":
        return {"error": "按钮上浮条没出现或类型不对", "st": st, "btn": btn}
    if not click_chip(send, ev, "介绍这个功能"):
        return {"error": "没有介绍这个功能芯片", "chips": st["chips"], "btn": btn}
    time.sleep(0.6)
    expanded = ev(js(_H + "return stripState();"))
    return {"chips": st["chips"], "expanded": expanded,
            "pass": (st["chips"] == ["介绍这个功能", "帮我做这一步", "加入对话"]
                     and expanded and expanded.get("expanded")
                     and (expanded.get("helpText") or "") != ""
                     and req_count(ev) == 0)}


def req_count(ev):
    return ev(js("return (window.__requests || []).length;"))


@probe("05_数据区域与表头")
def _(send, ev):
    if not reload(send, ev):
        return {"error": "reload 失败"}
    ev(js(_H + "await fixture(); armMock(); resetCompanion(); await closeSidebarIfAny(); true"))
    hdr = evq(ev, "(() => { const m = S.meta(); const s = m && m.sheets.find(x => x.id === m.activeSheetId); return s ? (s.primary && s.primary.headerRow) : null; })()")
    p = ev(js(_H + "const p = cellPoint(4, 1); return p;"))
    dwell(send, p["x"], p["y"], 2.4)
    st_range = ev(js(_H + "return stripState();"))
    h = ev(js(_H + "const p = cellPoint(0, 0); return p;"))
    move(send, h["x"], h["y"])
    time.sleep(2.6)
    st_header = ev(js(_H + "return stripState();"))
    return {"metaHeaderRow": hdr, "rangeStrip": st_range, "headerStrip": st_header,
            "pass": bool(st_range and st_range["kind"] == "range"
                         and st_range["chips"] == ["总结这块数据", "生成图表", "查找异常", "加入对话"]
                         and st_header and st_header["kind"] == "header"
                         and st_header["chips"] == ["换个样式", "加入对话"])}


@probe("06_校准_滚动与隐藏")
def _(send, ev):
    if not reload(send, ev):
        return {"error": "reload 失败"}
    ev(js(_H + "await fixture(); resetCompanion(); true"))
    results = []
    c = ev(js(_H + "const c = canvasInfo(); return { x: c.l + c.w / 2, y: c.t + c.h / 2 };"))
    # a. 滚动 0
    results.append(ev(js(_H + "return await comparePoints(40, '滚动0');")))
    # b. 非整数像素滚动（滚轮 37.5px）
    for _ in range(2):
        wheel(send, c["x"], c["y"], 37.5)
        time.sleep(0.35)
    scroll = evq(ev, "(() => { const s = api.getActiveWorkbook().getActiveSheet().getScrollState(); return { row: s.sheetViewStartRow, offY: s.offsetY }; })()")
    results.append(ev(js(_H + "return await comparePoints(40, '滚轮非整像素滚动');")))
    # c. 改行高列宽
    evq(ev, "(() => { const sh = api.getActiveWorkbook().getActiveSheet(); sh.setRowHeightsForced(0, 12, 40); sh.setColumnWidths(0, 3, 140); return true; })()")
    time.sleep(0.6)
    results.append(ev(js(_H + "return await comparePoints(40, '改行高列宽');")))
    # d. 隐藏一行一列
    ev(js("await S.runTask('rows-cols', { action: 'hide-rows', index: 3, count: 1 }); true"))
    ev(js("await S.runTask('rows-cols', { action: 'hide-cols', index: 1, count: 1 }); true"))
    time.sleep(0.6)
    results.append(ev(js(_H + "return await comparePoints(40, '隐藏1行1列');")))
    # e. 冻结首行首列（未滚动）
    ev(js("await S.runTask('freeze', { rows: 1, cols: 1 }); true"))
    time.sleep(0.6)
    results.append(ev(js(_H + "return await comparePoints(40, '冻结1x1');")))
    # f. 冻结 + 滚动（含横向滚轮：Univer 冻结后横向滚动会跳过冻结列，公式同样成立）
    for _ in range(3):
        wheel(send, c["x"], c["y"], 64)
        time.sleep(0.3)
    for _ in range(2):
        send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": int(c["x"]), "y": int(c["y"]), "deltaX": 88, "deltaY": 0})
        time.sleep(0.35)
    frozen = evq(ev, "(() => { const sh = api.getActiveWorkbook().getActiveSheet(); return { freeze: sh.getFreeze(), scroll: sh.getScrollState() }; })()")
    results.append(ev(js(_H + "return await comparePoints(40, '冻结+滚动');")))
    bad = [r for r in results if r.get("match") != r.get("n")]
    return {"scenarios": results, "scrollAfterWheel": scroll, "frozen": frozen,
            "pass": not bad, "failed": [r.get("label") for r in bad]}


@probe("07_校准_缩放与真实点击")
def _(send, ev):
    if not reload(send, ev):
        return {"error": "reload 失败"}
    ev(js(_H + "await fixture(); resetCompanion(); true"))
    out = {}
    for ratio in (0.8, 1.5):
        ev(js(f"await S.runTask('view', {{ action: 'zoom', ratio: {ratio} }}); true"))
        time.sleep(1.0)
        out[f"chain_{ratio}"] = ev(js(_H + f"return await comparePoints(40, '缩放{ratio}');"))
        # 真实点击对照：点 10 个随机点，读选区，对照 cellAt
        clicks = ev(js(_H + f"""
return (async () => {{
  const oracle = await makeOracle();
  const c = canvasInfo();
  // 取点范围要按缩放后的标题条算（150% 时行号条宽 69px，不是 46px）；
  // 离格子边界 2px 以内的点重新取——边界上的点真实点击会选到相邻一格，和命中算法对不对无关
  const mX = oracle.rowHeaderWidth * oracle.zoom + 10, mY = oracle.columnHeaderHeight * oracle.zoom + 10;
  const nearEdge = (x, y) => {{
    const o = oracle.at(x, y);
    return [[x - 2, y], [x + 2, y], [x, y - 2], [x, y + 2]].some(([a, b]) => {{ const q = oracle.at(a, b); return q.row !== o.row || q.col !== o.col; }});
  }};
  const pts = [];
  for (let guard = 0; pts.length < 10 && guard < 300; guard++) {{
    const x = c.l + mX + Math.random() * (c.w - mX - 40), y = c.t + mY + Math.random() * (c.h - mY - 70);
    if (!nearEdge(x, y)) pts.push({{ x, y }});
  }}
  return pts.map((p) => {{ const o = oracle.at(p.x, p.y); return {{ x: p.x, y: p.y, oracle: o }}; }});
}})()
"""))
        rows = []
        for pt in clicks:
            click(send, pt["x"], pt["y"])
            time.sleep(0.4)
            sel = evq(ev, "(() => { const sh = api.getActiveWorkbook().getActiveSheet(); const ir = sh.getSelection && sh.getSelection().getActiveRange() && sh.getSelection().getActiveRange().getRange(); return ir ? { row: ir.startRow, col: ir.startColumn } : null; })()")
            mine = ev(js(f"return S.companion.cellAt({pt['x']}, {pt['y']});"))
            # mineVsOracle：实现与 Univer 自己的命中结果是否一致（真正要看的结论）；
            # ok：真实点击选中的格子与实现是否一致
            same = bool(pt["oracle"] and mine and pt["oracle"]["row"] == mine["row"] and pt["oracle"]["col"] == mine["col"])
            rows.append({"oracle": pt["oracle"], "click": sel, "mine": mine, "mineVsOracle": same,
                         "ok": bool(same and sel and sel["row"] == mine["row"] and sel["col"] == mine["col"])})
        out[f"clicks_{ratio}"] = {"n": len(rows), "match": sum(1 for r in rows if r["ok"]),
                                  "mineMatchesOracle": sum(1 for r in rows if r["mineVsOracle"]), "rows": rows}
    ev(js("await S.runTask('view', { action: 'zoom', ratio: 1 }); true"))
    ok = all(out[f"chain_{r}"]["match"] == out[f"chain_{r}"]["n"] for r in (0.8, 1.5)) \
        and all(out[f"clicks_{r}"]["match"] == out[f"clicks_{r}"]["n"] for r in (0.8, 1.5))
    out["pass"] = ok
    return out


@probe("08_图片")
def _(send, ev):
    if not reload(send, ev):
        return {"error": "reload 失败"}
    ev(js(_H + """
await (async () => {
  const cv = document.createElement('canvas');
  cv.width = 160; cv.height = 100;
  const g = cv.getContext('2d');
  g.fillStyle = '#e5484d'; g.fillRect(0, 0, 160, 100);
  g.fillStyle = '#fff'; g.fillRect(20, 20, 120, 60);
  const url = cv.toDataURL('image/png');
  window.__imgB64 = url.split(',')[1];
  await fixture({ images: [{ sheetId: 's1', base64: window.__imgB64, extension: 'png', anchor: { col: 6, row: 2, width: 160, height: 100 } }] });
})();
armMock(); resetCompanion(); await closeSidebarIfAny(); true
"""))
    img = evq(ev, "(() => { const im = document.querySelector('.sheet-image[data-image-key]'); if (!im) return null; const r = im.getBoundingClientRect(); return { key: im.dataset.imageKey, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()")
    if not img:
        return {"error": "没有 .sheet-image[data-image-key]（data 属性接线失败或图片没渲染）"}
    dwell(send, img["x"], img["y"], 2.4)
    st = ev(js(_H + "return stripState();"))
    if not st or st.get("kind") != "image":
        return {"error": "图片浮条没出现", "st": st, "img": img}
    if not click_chip(send, ev, "解读这张图片"):
        return {"error": "没有解读这张图片芯片", "chips": st["chips"]}
    time.sleep(1.8)
    out = ev(js(_H + """
const user = (window.__requests[0] && window.__requests[0].messages || []).find((m) => m.role === 'user');
const parts = Array.isArray(user && user.content) ? user.content : [];
return {
  requestCount: reqCount(),
  hasImagePart: parts.some((p) => p.type === 'image_url' && p.image_url && String(p.image_url.url || '').startsWith('data:image')),
  textPart: (parts.find((p) => p.type === 'text') || {}).text || '',
};
"""))
    out["chips"] = st["chips"]
    out["pass"] = out.get("requestCount") == 1 and out.get("hasImagePart") and "解读这张图片" in out.get("textPart", "")
    return out


@probe("09_设置_关与立即与5秒")
def _(send, ev):
    out = {}
    # 关：永不出现
    ev(set_prefs("off"))
    if not reload(send, ev):
        return {"error": "reload 失败（off）"}
    ev(js(_H + "await fixture(); resetCompanion(); true"))
    p = ev(js(_H + "return cellPoint(4, 1);"))
    dwell(send, p["x"], p["y"], 2.6)
    out["off"] = {"strip": ev(js(_H + "return stripState();"))}
    # 立即：0.5 秒内出现
    ev(set_prefs("instant"))
    if not reload(send, ev):
        return {"error": "reload 失败（instant）"}
    ev(js(_H + "await fixture(); resetCompanion(); true"))
    p = ev(js(_H + "return cellPoint(4, 1);"))
    move(send, p["x"], p["y"])
    time.sleep(0.5)
    out["instant"] = {"strip": ev(js(_H + "return stripState();"))}
    # 停留 5 秒：4 秒不出现、5.6 秒出现
    ev(set_prefs("5s"))
    if not reload(send, ev):
        return {"error": "reload 失败（5s）"}
    ev(js(_H + "await fixture(); resetCompanion(); true"))
    p = ev(js(_H + "return cellPoint(4, 1);"))
    dwell(send, p["x"], p["y"], 4.0)
    at4 = ev(js(_H + "return stripState();"))
    time.sleep(1.6)
    at5_6 = ev(js(_H + "return stripState();"))
    out["5s"] = {"at4s": at4, "at5_6s": at5_6}
    ev(set_prefs("2s"))
    out["pass"] = bool(out["off"]["strip"] is None and out["instant"]["strip"] and out["instant"]["strip"]["kind"] == "range"
                       and at4 is None and at5_6 and at5_6.get("kind") == "range")
    return out


@probe("10_tellAi开关")
def _(send, ev):
    out = {}
    ev(set_prefs("2s", tell_ai=False))
    if not reload(send, ev):
        return {"error": "reload 失败（tellAi off）"}
    ev(js(_H + "await fixture(); armMock(); resetCompanion(); await closeSidebarIfAny(); true"))
    p = ev(js(_H + "return cellPoint(4, 1);"))
    dwell(send, p["x"], p["y"], 2.4)
    st = ev(js(_H + "return stripState();"))
    out["stripShownWithTellAiOff"] = bool(st and st.get("kind") == "range")
    if st:
        click_chip(send, ev, "总结这块数据")
        time.sleep(1.6)
        user = ev(js("""
return (() => {
  const user = (window.__requests[0] && window.__requests[0].messages || []).find((m) => m.role === 'user');
  const text = typeof (user && user.content) === 'string' ? user.content : ((user && user.content) || []).map((p) => p.text || '').join('');
  return String(text || '');
})()
"""))
        out["envHasFocusWhenOff"] = "鼠标最近停留=" in user
    # tellAi 开：环境块里要有
    ev(set_prefs("2s", tell_ai=True))
    if not reload(send, ev):
        return {"error": "reload 失败（tellAi on）"}
    ev(js(_H + "await fixture(); armMock(); resetCompanion(); await closeSidebarIfAny(); true"))
    p = ev(js(_H + "return cellPoint(4, 1);"))
    dwell(send, p["x"], p["y"], 2.4)
    click_chip(send, ev, "总结这块数据")
    time.sleep(1.6)
    user = ev(js("""
return (() => {
  const user = (window.__requests[0] && window.__requests[0].messages || []).find((m) => m.role === 'user');
  const text = typeof (user && user.content) === 'string' ? user.content : ((user && user.content) || []).map((p) => p.text || '').join('');
  return String(text || '');
})()
"""))
    out["envHasFocusWhenOn"] = "鼠标最近停留=" in user
    out["pass"] = bool(out["stripShownWithTellAiOff"] and not out.get("envHasFocusWhenOff") and out.get("envHasFocusWhenOn"))
    return out


@probe("11_冷却与静音")
def _(send, ev):
    if not reload(send, ev):
        return {"error": "reload 失败"}
    ev(js(_H + "await fixture(); armMock(); resetCompanion(); await closeSidebarIfAny(); true"))
    out = {}
    p = ev(js(_H + "return cellPoint(4, 1);"))
    dwell(send, p["x"], p["y"], 2.4)
    st = ev(js(_H + "return stripState();"))
    out["shown"] = bool(st and st.get("kind") == "range")
    keys = ev(js("return S.companion.cooldown();"))
    out["cooldownKeysAfterShow"] = keys
    # 移走再回来：60 秒内不再自动出现
    far = ev(js(_H + "const c = canvasInfo(); return { x: c.l + 46 + 88 * 8 + 44, y: c.t + 20 + 24 * 22 + 12 };"))
    move(send, far["x"], far["y"])
    time.sleep(0.6)
    dwell(send, p["x"], p["y"], 2.5)
    out["reShownWithinCooldown"] = ev(js(_H + "return stripState();"))
    # 静音：表头上点“不再提示”
    h = ev(js(_H + "return cellPoint(0, 0);"))
    move(send, h["x"], h["y"])
    time.sleep(2.6)
    st_h = ev(js(_H + "return stripState();"))
    out["headerStrip"] = bool(st_h and st_h.get("kind") == "header")
    if st_h:
        if not click_chip(send, ev, "不再提示"):
            return {"error": "没有不再提示按钮", "st": st_h}
        time.sleep(0.4)
        move(send, far["x"], far["y"])
        time.sleep(0.5)
        dwell(send, h["x"], h["y"], 2.6)
        out["headerAfterMute"] = ev(js(_H + "return stripState();"))
    keys = ev(js("return S.companion.cooldown();"))
    out["cooldownKeysFinal"] = keys
    out["pass"] = bool(out["shown"] and out["reShownWithinCooldown"] is None
                       and any(k.startswith("range:") for k in keys)
                       and out.get("headerStrip") and out.get("headerAfterMute") is None
                       and any(k.startswith("header:") for k in keys))
    return out


@probe("12_抑制")
def _(send, ev):
    if not reload(send, ev):
        return {"error": "reload 失败"}
    ev(js(_H + "window.__companionDbg = []; await fixture(); armMock(); resetCompanion(); await closeSidebarIfAny(); true"))
    out = {}
    p = ev(js(_H + "return cellPoint(4, 1);"))
    # a. 帮助中心弹窗（.modal-mask）
    btn = evq(ev, "(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.title || '') === '帮助中心' && x.getBoundingClientRect().width > 0); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()")
    if btn:
        click(send, btn["x"], btn["y"])
        time.sleep(0.6)
        out["modalOpen"] = ev(js("return !!document.querySelector('.modal-mask');"))
        dwell(send, p["x"], p["y"], 2.5)
        out["stripWithModal"] = ev(js(_H + "return stripState();"))
        close_btn = evq(ev, "(() => { const b = document.querySelector('.modal-mask .settings-close'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()")
        if close_btn:
            click(send, close_btn["x"], close_btn["y"])
            time.sleep(0.5)
    # b. 帮助模式
    if btn:
        click(send, btn["x"], btn["y"])
        time.sleep(0.5)
        enter = ev(js("""
return (() => {
  const b = [...document.querySelectorAll('.modal-mask button')].find((x) => x.textContent.includes('进入帮助模式'));
  if (!b) return null;
  b.click();
  return true;
})()
"""))
        time.sleep(0.8)
        out["helpModeOn"] = ev(js("return !!document.querySelector('.help-btn.on') || document.body.classList.contains('help-mode');"))
        dwell(send, p["x"], p["y"], 2.5)
        out["stripWithHelpMode"] = ev(js(_H + "return stripState();"))
        press_escape(send)
        time.sleep(0.5)
        evq(ev, "(() => { const b = document.querySelector('.help-btn.on'); if (b) b.click(); return true; })()")
        time.sleep(0.5)
    # c. 应用里的弹出层打开（技能中心 .skill-overlay；blocked() 把它当浮层）。
    #    另经 dbg 实测：Univer 右键菜单渲染成 .univer-popup（闲置常驻 -9997，打开进视口），
    #    blocked() 用同一套判断；探针里右键偶发不开菜单，这里用确定性的弹层代替。
    c = ev(js(_H + "return (() => { const b = [...document.querySelectorAll('button')].find((x) => (x.title || '') === '技能中心' && x.getBoundingClientRect().width > 0); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })();"))
    if c:
        click(send, c["x"], c["y"])
        time.sleep(0.6)
        out["ctxMenuOpen"] = ev(js("return !!document.querySelector('.skill-overlay');"))
        dwell(send, p["x"], p["y"], 2.5)
        out["stripWithCtxMenu"] = ev(js(_H + "return stripState();"))
        cb = ev(js(_H + "return (() => { const b = [...document.querySelectorAll('.skill-overlay button')].find((x) => (x.getAttribute('aria-label') || x.title || x.textContent || '').includes('关闭')); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })();"))
        if cb:
            click(send, cb["x"], cb["y"])
            time.sleep(0.5)
        else:
            ev(js("return (() => { const o = document.querySelector('.skill-overlay'); if (o) o.remove(); return true; })();"))
            time.sleep(0.3)
    else:
        out["ctxMenuOpen"] = "no-skill-btn"
    # d. AI 正忙（假模型挂起不返回）
    ev(js(_H + "window.__moves = 0; document.addEventListener('pointermove', () => window.__moves++, { passive: true, capture: true }); armMock(60000); true"))
    chart = evq(ev, "await (async () => { await S.runTask('chart-create', { range: 'A1:D11', kind: 'bar', title: '销售趋势' }); await sleep(800); const b = document.querySelector('.chart-box[data-chart-id]'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()")
    dwell(send, chart["x"], chart["y"], 2.4)
    ev(js(_H + "window.__diagAfterDwell = { moves: window.__moves, why: (window).__companionBlockedWhy, strip: stripState() }; true"))
    if not click_chip(send, ev, "解读这张图"):
        return {"error": "忙测：没点中解读这张图",
                "strip": ev(js(_H + "return stripState();")),
                "cooldown": ev(js("return S.companion.cooldown();")),
                "elementAt": ev(js(f"return (() => {{ const el = document.elementFromPoint({chart['x']}, {chart['y']}); return el ? el.tagName + '.' + String(el.className).slice(0, 40) : null; }})();")),
                "blockedEvidence": ev(js("""
return {
  modalMask: !!document.querySelector('.modal-mask, .popover, .capture-overlay, .skill-overlay, .page-list-overlay, .help-float'),
  popups: [...document.querySelectorAll('.univer-popup')].map((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }).filter((r) => r.w > 0 && r.h > 0 && r.x < innerWidth && r.y < innerHeight),
  helpModeBtn: !!document.querySelector('.help-btn.on'),
  chartBox: !!document.querySelector('.chart-box[data-chart-id]'),
  afterDwell: (window).__diagAfterDwell || null,
  siriOrb: document.querySelector('.siri-orb') ? document.querySelector('.siri-orb').className : null,
  bodyClass: document.body.className,
  blockedWhy: (window).__companionBlockedWhy,
  dbg: window.__companionDbg || [],
};
"""))}
    time.sleep(1.2)
    out["busy"] = ev(js("return (window.__requests || []).length;"))
    dwell(send, p["x"], p["y"], 2.6)
    out["stripWhileBusy"] = ev(js(_H + "return stripState();"))
    out["pass"] = bool(out.get("modalOpen") and out.get("stripWithModal") is None
                       and out.get("stripWithHelpMode") is None
                       and out.get("ctxMenuOpen") and out.get("stripWithCtxMenu") is None
                       and out.get("busy", 0) >= 1 and out.get("stripWhileBusy") is None)
    return out


@probe("13_页面")
def _(send, ev):
    if not reload(send, ev):
        return {"error": "reload 失败"}
    ev(js(_H + "window.__companionDbg = []; await fixture(); armMock(); resetCompanion(); await closeSidebarIfAny(); true"))
    ev(js("window.__pageCreated = await S.runTask('page-create', { title: '说明页', html: '<!doctype html><html><body style=\"font-family:sans-serif\"><h1>说明</h1><p>这是一个探针页面。</p></body></html>' }).catch((e) => ({ error: String(e) })); true"))
    ps = ev(js("""
return (async () => {
  for (let i = 0; i < 10; i++) {
    if (window.__pageCreated && window.__pageCreated.id && S.pages().length) return [window.__pageCreated.id];
    await sleep(300);
  }
  return [];
})()
"""))
    if not ps:
        return {"error": "页面没建出来", "created": ev(js("return window.__pageCreated;")), "pages": ev(js("return S.pages();")), "docs": ev(js("return S.docs();"))}
    ev(js("return await S.runTask('page-open', { id: " + json.dumps(ps[-1]) + " }); true"))
    time.sleep(1.2)
    out = {}
    tab = evq(ev, "(() => { const t = document.querySelector('.page-tab[data-page-id]'); if (!t) return null; const r = t.getBoundingClientRect(); return { id: t.dataset.pageId, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()")
    if not tab:
        return {"error": "没有 .page-tab[data-page-id]（data 属性接线失败）", "tabs": ev(js("return [...document.querySelectorAll('.page-tab')].map((t) => t.textContent);"))}
    dwell(send, tab["x"], tab["y"], 2.5)
    st_tab = ev(js(_H + "return stripState();"))
    out["tabStrip"] = st_tab
    press_escape(send)
    time.sleep(0.4)
    # 页面正文（iframe）：父页面收不到指针事件，轮询识别；浮条固定在页面头部右下方
    frame = evq(ev, "(() => { const f = document.querySelector('.page-overlay iframe'); if (!f) return null; const r = f.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, r }; })()")
    if not frame:
        return {"error": "没有 .page-overlay iframe"}
    ev(js("return (() => { try { S.companion.reset(); } catch (e) {} return true; })();"))
    edge = ev(js(_H + """
return (() => { const f = document.querySelector('.page-overlay iframe'); const r = f.getBoundingClientRect(); return { x: Math.max(4, r.right - 60), y: r.top - 2 }; })();
"""))
    move(send, edge["x"], edge["y"])
    time.sleep(0.6)
    out["stripJustAfterEnter"] = ev(js(_H + "return stripState();"))
    time.sleep(2.9)
    st_body = ev(js(_H + """
const head = document.querySelector('.page-overlay .page-head');
const hr = head && head.getBoundingClientRect();
const s = stripState();
return { strip: s, headBottom: hr ? hr.bottom : null, headRight: hr ? hr.right : null,
  iframeHover: document.querySelector('.page-overlay iframe') ? document.querySelector('.page-overlay iframe').matches(':hover') : null,
  cooldown: S.companion.cooldown(),
  dbg: window.__companionDbg || [] };
"""))
    out["bodyStrip"] = st_body.get("strip") if isinstance(st_body, dict) else st_body
    out["bodyDebug"] = st_body
    out["pass"] = bool(st_tab and st_tab.get("kind") == "page" and st_tab.get("chips") == ["总结这个页面", "修改页面", "加入对话"]
                       and out.get("bodyStrip") and out.get("bodyStrip", {}).get("kind") == "page")
    evq(ev, "await (async () => { const b = [...document.querySelectorAll('.page-actions button')].find((b) => /返回表格/.test(b.textContent)); if (b) b.click(); await sleep(400); return true; })()")
    return out


@probe("14_对比度与主题")
def _(send, ev):
    if not reload(send, ev):
        return {"error": "reload 失败"}
    ev(js(_H + "window.__companionDbg = []; await fixture(); resetCompanion(); await closeSidebarIfAny(); true"))
    p = ev(js(_H + "return cellPoint(4, 1);"))
    st = None
    for _ in range(3):
        dwell(send, p["x"], p["y"], 2.4)
        st = ev(js(_H + "return stripState();"))
        if st:
            break
        ev(js(_H + "return (() => { try { S.companion.reset(); } catch (e) {} return true; })();"))
    if not st:
        return {"error": "浮条没出现，无法量对比度",
                "cooldown": ev(js("return S.companion.cooldown();")),
                "dbg": ev(js("return window.__companionDbg || [];"))}
    # 六个主题一次算完（单次 evaluate 内同步切换 data-theme 并读计算样式；
    # 分多次 ev 的话浮条可能被环境的偶发 blur/遮挡收走，量不到）
    rows = ev(js(_H + """
const themes = ["", "spring", "summer", "autumn", "winter", "dark"];
const lum = (c) => {
  const m = c.match(/rgba?\\(([\\d.]+),\\s*([\\d.]+),\\s*([\\d.]+)(?:,\\s*([\\d.]+))?\\)/);
  if (!m) return null;
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(+m[1]) + 0.7152 * f(+m[2]) + 0.0722 * f(+m[3]);
};
const ratio = (fg, bg) => {
  const l1 = lum(fg), l2 = lum(bg);
  if (l1 == null || l2 == null) return null;
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
};
const el0 = document.querySelector('.companion-strip');
if (!el0) return { stripGone: true };
const out = [];
const saved = document.documentElement.dataset.theme || "";
for (const t of themes) {
  document.documentElement.dataset.theme = t;
  const bgc = getComputedStyle(el0).backgroundColor;
  const chip = el0.querySelector('.companion-chip');
  const mute = el0.querySelector('.companion-mute');
  const close = el0.querySelector('.companion-close');
  out.push({
    theme: t || '默认',
    bg: bgc,
    chip: ratio(getComputedStyle(chip).color, bgc),
    mute: ratio(getComputedStyle(mute).color, bgc),
    close: ratio(getComputedStyle(close).color, bgc),
  });
}
document.documentElement.dataset.theme = saved;
return out;
"""))
    if isinstance(rows, dict):
        return {"error": "量对比度时浮条不见了", **rows}
    bad = [r for r in rows if not r or min(x for x in (r.get("chip"), r.get("mute"), r.get("close")) if x is not None) < 4.5]
    return {"rows": rows, "pass": not bad, "badThemes": [r.get("theme") if r else "?" for r in bad]}


@probe("15_Esc与轮询与排除类名")
def _(send, ev):
    if not reload(send, ev):
        return {"error": "reload 失败"}
    ev(js(_H + "await fixture(); armMock(); resetCompanion(); await closeSidebarIfAny(); true"))
    out = {}
    p = ev(js(_H + "return cellPoint(4, 1);"))
    dwell(send, p["x"], p["y"], 2.4)
    st = ev(js(_H + "return stripState();"))
    out["shown"] = bool(st and st.get("kind") == "range")
    press_escape(send)
    time.sleep(0.4)
    out["afterEsc"] = ev(js(_H + "return stripState();"))
    # 轮询不常驻：没打开页面时，伴随组件自己不起 300ms 的 setTimeout。
    # 只数调用栈里带 CompanionLayer 的调用——应用里别的组件（分组大纲的 tick 等）本来就有 300ms 的自续定时器，
    # 原来数全部定时器，阈值贴着噪声，会随机失败
    out["noPageTimeout300"] = ev(js("""
let n = 0;
await new Promise((done) => {
  const orig = window.setTimeout;
  window.setTimeout = function (fn, d, ...a) { if (d === 300 && String(new Error().stack).includes("CompanionLayer")) n++; return orig.call(window, fn, d, ...a); };
  setTimeout(() => { window.setTimeout = orig; done(); }, 2500);
});
return { count300: n };
"""))
    # 打开页面后：300ms 轮询存在
    evq(ev, "await (async () => { const r = await S.runTask('page-create', { title: '轮询页', html: '<h1>x</h1>' }); for (let i = 0; i < 10 && !S.pages().length; i++) await sleep(300); await S.runTask('page-open', { id: (r && r.id) || S.pages()[0].id }); await sleep(800); return true; })()")
    out["pageOpenTimeout300"] = ev(js("""
let n = 0;
await new Promise((done) => {
  const orig = window.setTimeout;
  window.setTimeout = function (fn, d, ...a) { if (d === 300 && String(new Error().stack).includes("CompanionLayer")) n++; return orig.call(window, fn, d, ...a); };
  setTimeout(() => { window.setTimeout = orig; done(); }, 2500);
});
return { count300: n };
"""))
    evq(ev, "await (async () => { const b = [...document.querySelectorAll('.page-actions button')].find((b) => /返回表格/.test(b.textContent)); if (b) b.click(); return true; })()")
    # 排除类名核实（逐个 selector 在当前界面下是否真的存在；.voice-assistant 等只在对应界面存在，用静态检查佐证）
    evq(ev, "await (async () => { for (let i = 0; i < 3; i++) { document.querySelector('.icon-btn[aria-label=\"打开智能侧边栏\"]')?.click(); await sleep(500); if (document.querySelector('.agent-sidebar')) break; } return true; })()")
    out["excludeSelectors"] = ev(js("""
return (() => {
  const sels = ['.agent-sidebar', '.doc-tabs', '.siri-orb', '.settings-close', '.companion-strip'];
  const out = {};
  for (const s of sels) out[s] = !!document.querySelector(s);
  out.univerScrollbarLike = [...new Set([...document.querySelectorAll('[class*=scrollbar], [class*=scroll-bar]')].map((e) => e.className.toString().split(' ')[0]))].slice(0, 6);
  out.sheetBarLike = [...new Set([...document.querySelectorAll('[class*=sheet-bar], [class*=sheet-tab], [class*=bottom-bar]')].map((e) => e.className.toString().split(' ')[0]))].slice(0, 6);
  return out;
})()
"""))
    # 关闭页面后轮询应随之停止
    time.sleep(0.5)
    out["afterCloseTimeout300"] = ev(js("""
let n = 0;
await new Promise((done) => {
  const orig = window.setTimeout;
  window.setTimeout = function (fn, d, ...a) { if (d === 300 && String(new Error().stack).includes("CompanionLayer")) n++; return orig.call(window, fn, d, ...a); };
  setTimeout(() => { window.setTimeout = orig; done(); }, 2500);
});
return { count300: n };
"""))
    out["noPageCompanion300"] = out["noPageTimeout300"]["count300"]
    out["pageOpenCompanion300"] = out["pageOpenTimeout300"]["count300"]
    out["afterCloseCompanion300"] = out["afterCloseTimeout300"]["count300"]
    out["pass"] = bool(out["shown"] and out["afterEsc"] is None
                       and out["noPageCompanion300"] == 0
                       and out["pageOpenCompanion300"] >= 3
                       and out["afterCloseCompanion300"] == 0
                       and out["excludeSelectors"][".agent-sidebar"] and out["excludeSelectors"][".doc-tabs"])
    return out


if __name__ == "__main__":
    run(PROBES)
