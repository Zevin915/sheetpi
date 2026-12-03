#!/usr/bin/env python3
"""图表四件事的探针（2026-11-26 用户实测）：第二张图压在第一张上 / 拖动不会自动对齐 / 助手改图只会删除重建 / 截图不会缩放。

运行（dev server 在 5188；浏览器经静音 harness 启动，窗口开得大一些，屏幕下方的图也要拖得到）：
    SHEETPI_URL=http://localhost:5188/ .venv/bin/python3 audit-tools/probes/chart_layout_probe.py
结果里每个布尔值都是断言（true = 通过）；有 false 或 PROBE_ERROR 时退出码为 1。以 _ 开头的键是原始数据。

覆盖：
    no_overlap       AI 建、界面向导建、导入的图（两格锚定 / 另带 ext），各种先后顺序下后一张不压前一张；上下排时留间距
    drag_snap        真实鼠标拖动（CDP）：靠近别的图表时吸到它的边、紧挨着放留 24 像素间距、画参考线；离得远不吸；Esc 取消；
                     放下后位置（含格子里的偏移）写进图表模型
    chart_update     task(chart-update) 原地改图：id、位置、张数不变；只改类型时原来的堆叠 / 平滑 / 数值列 / 外观都在；
                     只改外观；换范围；聚合；导入的图；不带 id 改最近一张；找不到 id 报错；配色真的生效
    screenshot_zoom  task(screenshot) 的 zoom：缩小、放大、fit（装不下自动再降一档）；超出范围收到 0.4–2.5；看不懂的不缩放；
                     每次截完恢复原来的缩放和滚动（工具报错也恢复）；截出来的图不是空白，缩放时图表图层跟着比例走
    no_hook_follow   模拟正式版（删掉 window.__SHEETPI__ 调试钩子）：图表和图片仍跟随滚轮滚动（滚回原位）、
                     缩放到 80% 时按 0.8 倍缩放且左上角仍压在原锚点上；结束时把钩子放回去
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run, failed_flags, js  # noqa: E402

TRY = "const tryIt = (p) => Promise.resolve().then(() => p()).then((r) => ({ ok: true, r }), (e) => ({ ok: false, e: String(e?.message ?? e) }));"

DATA = r"""
const put = (cells, r, c, v) => { (cells[r] = cells[r] || {})[c] = C(v, typeof v === "string" ? { t: 1 } : {}); };
const base = {};
["月份", "广告投入", "销售额", "利润"].forEach((h, c) => put(base, 0, c, h));
for (let r = 1; r <= 7; r++) { put(base, r, 0, r + "月"); put(base, r, 1, 10 + r * 3); put(base, r, 2, 50 + r * 7); put(base, r, 3, 5 + r * 2); }
"""


@probe("no_overlap")
def _():
    return TRY + DATA + r"""
const fresh = async (name, cells) => { await S.loadSnapshot(mk(JSON.parse(JSON.stringify(cells || base)), name, { sheetName: "数据" }), name + ".xlsx", null); await sleep(900); };
const boxes = async () => { await sleep(800); return [...document.querySelectorAll(".chart-box")].map((el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }); };
const overlaps = (rs) => { const out = []; for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) { const w = Math.min(rs[i].r, rs[j].r) - Math.max(rs[i].l, rs[j].l), h = Math.min(rs[i].b, rs[j].b) - Math.max(rs[i].t, rs[j].t); if (w > 2 && h > 2) out.push([i, j, Math.round(w), Math.round(h)]); } return out; };
const fmt = (rs) => rs.map((r) => `${Math.round(r.w)}x${Math.round(r.h)}@${Math.round(r.l)},${Math.round(r.t)}`);
const stacked = (rs) => rs.length === 2 && Math.abs(rs[1].l - rs[0].l) < 2 && rs[1].t - rs[0].b >= 24 - 1;   // 第二张在第一张下面、左边对齐、间距不小于 24 像素
const below = (rs) => rs.length === 2 && rs[1].t - rs[0].b >= 24 - 1;                                        // 只要求在下面且留间距（两张图的起点列不同，不强求左边对齐）
const gap = (rs) => Math.round(rs[1].t - rs[0].b);
const uiInsert = async () => { const sh = api.getActiveWorkbook().getActiveSheet(); sh.setActiveRange?.(sh.getRange(0, 0, 8, 4)); await sleep(400);
  document.querySelector('button[title^="插入图表"]')?.click(); await sleep(700);
  const btn = [...document.querySelectorAll(".chart-modal button")].find((b) => b.textContent.trim() === "插入图表"); btn?.click(); await sleep(600); return !!btn; };
const aiCreate = (title, kind = "line") => S.runTask("chart-create", { range: "A1:D8", kind, title });
// 导入的图：两格锚定（从 E1 到 M19，实际跨 8 列 × 18 行）；withExt 时另带 ext（480×300），和实际跨度不一致
const withImported = async (name, withExt) => {
  await fresh(name); await aiCreate("导入样", "bar");
  const snap = await S.getSnapshot(); const ch = snap.__charts[0];
  ch.anchor = { col: 4, row: 0, colOff: 0, rowOff: 0, toCol: 12, toRow: 18, ...(withExt ? { width: 480, height: 300 } : {}) };
  ch.source = "imported"; ch.rawPath = "xl/charts/chart1.xml";
  await S.loadSnapshot(snap, name + "b.xlsx", null); await sleep(900);
};
const res = {};
{ await fresh("S1"); await aiCreate("第一张", "bar"); await aiCreate("第二张"); const b = await boxes(); res.ai_then_ai = { n: b.length, o: overlaps(b), ok: b.length === 2 && overlaps(b).length === 0 && stacked(b), gap: gap(b), boxes: fmt(b) }; }
{ await fresh("S2"); const u1 = await uiInsert(); const u2 = await uiInsert(); const b = await boxes(); res.ui_then_ui = { n: b.length, o: overlaps(b), ok: u1 && u2 && b.length === 2 && overlaps(b).length === 0 && stacked(b), gap: gap(b), boxes: fmt(b) }; }
{ await fresh("S3"); await uiInsert(); await aiCreate("AI 的图"); const b = await boxes(); res.ui_then_ai = { n: b.length, o: overlaps(b), ok: b.length === 2 && overlaps(b).length === 0 && stacked(b), gap: gap(b), boxes: fmt(b) }; }
{ await fresh("S4"); await aiCreate("AI 的图", "bar"); await uiInsert(); const b = await boxes(); res.ai_then_ui = { n: b.length, o: overlaps(b), ok: b.length === 2 && overlaps(b).length === 0 && stacked(b), gap: gap(b), boxes: fmt(b) }; }
{ await withImported("S5", false); const b0 = await boxes(); await aiCreate("AI 的图"); const b = await boxes();
  res.imported_twoCell = { n: b.length, o: overlaps(b), ok: b0.length === 1 && Math.round(b0[0].w) === 704 && Math.round(b0[0].h) === 432 && b.length === 2 && overlaps(b).length === 0 && below(b), gap: gap(b), boxes: fmt(b0), all: fmt(b) }; }
{ await withImported("S6", true); const b0 = await boxes(); await aiCreate("AI 的图"); const b = await boxes();
  res.imported_withExt = { n: b.length, o: overlaps(b), ok: b0.length === 1 && Math.round(b0[0].w) === 704 && b.length === 2 && overlaps(b).length === 0 && below(b), gap: gap(b), boxes: fmt(b0), all: fmt(b) }; }
{ const wide = JSON.parse(JSON.stringify(base)); for (let r = 0; r < 8; r++) for (let c = 4; c < 20; c++) put(wide, r, c, r === 0 ? "列" + (c + 1) : r * (c + 1));
  await fresh("S7", wide); await S.runTask("chart-create", { range: "A1:T8", kind: "bar", title: "W1" }); await S.runTask("chart-create", { range: "A1:T8", kind: "line", title: "W2" });
  const b = await boxes(); res.wide_table = { n: b.length, o: overlaps(b), ok: b.length === 2 && overlaps(b).length === 0, boxes: fmt(b) }; }
{ await fresh("S8"); for (const t of ["一", "二", "三", "四"]) await aiCreate("连建" + t, "bar"); const b = await boxes();
  res.four_in_a_row = { n: b.length, o: overlaps(b), ok: b.length === 4 && overlaps(b).length === 0 && b.slice(1).every((x, i) => x.t - b[i].b >= 24 - 1 && Math.abs(x.l - b[0].l) < 2), gaps: b.slice(1).map((x, i) => Math.round(x.t - b[i].b)), boxes: fmt(b) }; }
return {
  ai_then_ai_noOverlap: res.ai_then_ai.ok, ai_gapAtLeast24: res.ai_then_ai.gap >= 24,
  ui_then_ui_noOverlap: res.ui_then_ui.ok, ui_gapAtLeast24: res.ui_then_ui.gap >= 24,
  ui_then_ai_noOverlap: res.ui_then_ai.ok, ai_then_ui_noOverlap: res.ai_then_ui.ok,
  imported_twoCell_drawn704x432: res.imported_twoCell.boxes[0].startsWith("704x432@"),
  imported_gapIs24: res.imported_twoCell.gap === 24 && res.imported_withExt.gap === 24,
  imported_twoCell_then_ai_noOverlap: res.imported_twoCell.ok, imported_withExt_then_ai_noOverlap: res.imported_withExt.ok,
  wide_table_noOverlap: res.wide_table.ok, four_in_a_row_noOverlap: res.four_in_a_row.ok,
  everyScenario_hasNoOverlappingPair: Object.values(res).every((x) => x.o.length === 0),
  _raw: res,
};
"""


class Mouse:
    """CDP 鼠标 / 按键：页面收到的是真实的 pointer / click / keydown 事件。"""

    def __init__(self, send):
        self.send = send
        self.pos = (0.0, 0.0)      # 鼠标当前所在位置

    def click_here(self):
        """在鼠标当前位置按下、抬起（不先移动：图表在“移动中”会跟着任何鼠标移动走）。"""
        x, y = self.pos
        self.send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": "left", "buttons": 1, "clickCount": 1})
        self.send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": "left", "buttons": 0, "clickCount": 1})

    def move(self, x, y, pressed=False):
        self.pos = (float(x), float(y))
        self.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y, "button": "left" if pressed else "none", "buttons": 1 if pressed else 0})

    def click(self, x, y):
        self.move(x, y)
        self.send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": "left", "buttons": 1, "clickCount": 1})
        self.send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": "left", "buttons": 0, "clickCount": 1})

    def drag(self, x, y, dx, dy, steps=8):
        self.move(x, y, True)
        for i in range(1, steps + 1):
            self.move(x + dx * i / steps, y + dy * i / steps, True)
            time.sleep(0.04)

    def escape(self):
        """Esc 取消。在页面里派发按键事件（走的是同一个 window.keydown 处理函数）。
        不用 CDP 的 Input.dispatchKeyEvent 发 Esc：实测无头 Chrome 收到之后动画帧回调就再也不触发（rAF 0 帧），
        之后所有“等一帧”的操作都会卡死，后面的探针全部超时。真实浏览器没有这个问题。"""
        self.send("Runtime.evaluate", {"expression": "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); true", "returnByValue": True})


@probe("drag_snap")
def _(send, ev):
    setup = ev(js(TRY + DATA + r"""
// 第一张用任务建（锚在 E1）；第二张直接放进模型，摆在第一张的右下方（屏幕坐标由探针读回）
await S.loadSnapshot(mk(JSON.parse(JSON.stringify(base)), "拖动对齐", { sheetName: "数据" }), "拖动对齐.xlsx", null);
await sleep(900);
const a = await S.runTask("chart-create", { range: "A1:D8", kind: "bar", title: "甲" });
await sleep(700);
const snap = await S.getSnapshot();
const A = snap.__charts.find((c) => c.id === a.id);
snap.__charts.push({ ...JSON.parse(JSON.stringify(A)), id: "drag-b", title: "乙", anchor: { col: 9, row: 20, width: 720, height: 420 } });
await S.loadSnapshot(snap, "拖动对齐.xlsx", null);
await sleep(1200);
const rect = (id) => { const r = document.querySelector(`.chart-box[data-chart-id="${id}"]`)?.getBoundingClientRect(); return r ? { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height } : null; };
const g = document.querySelector(".grid-wrap").getBoundingClientRect();
const scroll0 = api.getActiveWorkbook().getActiveSheet().getScrollState();
return { a: a.id, A: rect(a.id), B: rect("drag-b"), grid: { w: g.width, h: g.height, l: g.left, t: g.top }, zoom: api.getActiveWorkbook().getActiveSheet().getZoom(), scroll0 };
"""))
    m = Mouse(send)
    a, A, B = setup["a"], setup["A"], setup["B"]
    out = {"_setup": setup}

    def state():
        return ev(r"""(() => { const b = document.querySelector('.chart-box[data-chart-id="drag-b"]'); const r = b.getBoundingClientRect();
          const gv = document.querySelector(".chart-guide.v"), gh = document.querySelector(".chart-guide.h");
          return { cls: b.className, l: r.left, t: r.top, hint: !!document.querySelector(".chart-move-hint"), gv: gv ? parseFloat(gv.style.left) : null, gh: gh ? parseFloat(gh.style.top) : null }; })()""")

    def rect_of(cid):
        return ev(r"""(() => { const r = document.querySelector('.chart-box[data-chart-id="%s"]').getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; })()""" % cid)

    def model():
        return ev(js("const all = (await S.getSnapshot()).__charts; const c = all.find((x) => x.id === 'drag-b'); return { anchor: c.anchor, anchorMoved: c.anchorMoved === true, n: all.length, aAnchor: all.find((x) => x.id === '%s').anchorMoved === true };" % a))

    def move_button():
        """“移动图表”按钮在屏幕上的中心点（每次现读：图挪动后按钮跟着走）。"""
        r = ev(r"""(() => { const b = document.querySelector('.chart-box[data-chart-id="drag-b"] .chart-move').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()""")
        return r["x"], r["y"]

    # 1) 往左上拖到第一张的正下方，故意差 3 像素：应当吸到“左边对齐 + 下边留 24 像素间距”
    target = {"l": A["l"], "t": A["b"] + 24}
    bx, by = move_button()
    m.click(bx, by)
    time.sleep(0.2)
    s0 = state()
    m.drag(bx, by, target["l"] + 3 - B["l"], target["t"] + 3 - B["t"])
    time.sleep(0.3)
    s1 = state()
    m.click_here()                                          # 鼠标此刻就在图里面（右上角）→ 点一下放下
    time.sleep(0.6)
    s2 = state()
    mod1 = model()
    A1 = rect_of(a)

    # 2) 再拖到第一张的右边，故意差 3 像素：吸到“右边留 24 像素间距”；上下离任何参考线都远，不吸
    # 上边取“离第一张图的顶边 84 像素”：离它的顶、底、中线都超过吸附距离（8 像素），也落在两行分界线的正中间，上下都不该吸。
    # （原来取 60：第一张图是 540 高时，那里恰好是“和它垂直居中”的吸附点，会被正常地吸住）
    target2 = {"l": A1["r"] + 24, "t": A1["t"] + 84}
    bx2, by2 = move_button()
    m.click(bx2, by2)
    time.sleep(0.2)
    m.drag(bx2, by2, target2["l"] + 3 - s2["l"], target2["t"] - s2["t"])
    time.sleep(0.3)
    s3 = state()
    m.click_here()
    time.sleep(0.6)
    s4 = state()
    mod2 = model()

    # 3) 拖到离什么都远的地方：不吸；按 Esc 取消，位置不变
    bx3, by3 = move_button()
    m.click(bx3, by3)
    time.sleep(0.2)
    # 落点选在两行 / 两列分界线的正中间，离第一张图的边和中线也远：哪里都不该吸
    m.drag(bx3, by3, -200, 120)
    time.sleep(0.3)
    s5 = state()
    m.escape()
    time.sleep(0.5)
    s6 = state()
    mod_after_escape = model()
    A2 = rect_of(a)

    def near(x, y, tol=1.01):
        return x is not None and y is not None and abs(x - y) < tol

    # 期望的落点按第一张图的实际位置算，不写死行号列号：新建图表的大小现在随窗口变（chartWizard.defaultChartSize），
    # 写死的数字只在某种大小下成立。换算规则和应用里放下时的 cellAtPx 一致：列宽 88、行高 24、列头 50、行头 24
    def cell_of(sheet_x, sheet_y):
        x, y = round(sheet_x), round(sheet_y)
        col = max(0, int((x - 50) // 88)) if x >= 50 else 0
        row = max(0, int((y - 24) // 24)) if y >= 24 else 0
        return {"col": col, "row": row, "offX": x - (50 + col * 88), "offY": y - (24 + row * 24)}

    def same_cell(anchor, exp):
        return all(anchor.get(k) == exp[k] for k in ("col", "row", "offX", "offY"))

    # 第一段：吸到第一张图的正下方（左边对齐、下边留 24）；60% 缩放那一段落的是同一个位置
    exp_below = cell_of(A["l"] - setup["grid"]["l"], (A["b"] - setup["grid"]["t"]) + 24)
    # 第二段：吸到第一张图右边（右边留 24），上下不吸、停在鼠标带到的位置
    exp_beside = cell_of((A1["r"] - setup["grid"]["l"]) + 24, target2["t"] - setup["grid"]["t"])

    # 4) 工作表缩放到 60% 再拖：鼠标在屏幕上移动的距离要换算回表上的像素，吸附结果和 100% 时一样
    ev(js("api.getActiveWorkbook().getActiveSheet().zoom(0.6); await sleep(900); return true;"))
    Az = rect_of(a)
    Bz = rect_of("drag-b")
    targetZ = {"l": Az["l"], "t": Az["b"] + 24 * 0.6}
    bx4, by4 = move_button()
    m.click(bx4, by4)
    time.sleep(0.2)
    # 横向照例故意差 3 个屏幕像素；纵向只差 1 个：60% 缩放下 1 个屏幕像素 = 1.67 个表上像素，而“正下方留间距”的吸附点
    # （第一张图底边 + 24）离下面最近的行线可能只有 12 个表上像素，差 3 个像素再算上鼠标坐标取整，就会离行线更近、被吸到行线上
    m.drag(bx4, by4, targetZ["l"] + 3 - Bz["l"], targetZ["t"] + 1 - Bz["t"])
    time.sleep(0.3)
    s7 = state()
    m.click_here()
    time.sleep(0.6)
    s8 = state()
    mod3 = model()
    Az2 = rect_of(a)
    ev(js("api.getActiveWorkbook().getActiveSheet().zoom(1); await sleep(600); return true;"))

    out.update({
        "_s0": s0, "_s1": s1, "_s2": s2, "_s3": s3, "_s5": s5, "_s6": s6, "_model1": mod1, "_model2": mod2, "_modelAfterEscape": mod_after_escape, "_target": target, "_target2": target2,
        "bothVisible_beforeDrag": setup["grid"]["h"] > (B["b"] - setup["grid"]["t"]) + 20 and setup["zoom"] == 1,
        "moveButton_startsMoving": "moving" in s0["cls"] and s0["hint"] is True,
        "nearPeer_snapsLeftEdge": near(s1["l"], A["l"]),
        "nearPeer_snapsBelowWithGap24": near(s1["t"] - A["b"], 24),
        "snapped_showsGuides": "snapped" in s1["cls"] and near(s1["gv"], A["l"] - setup["grid"]["l"]) and near(s1["gh"], A["b"] - setup["grid"]["t"]),
        "click_dropsIt": "moving" not in s2["cls"] and s2["hint"] is False and s2["gv"] is None and s2["gh"] is None and near(s2["l"], s1["l"]) and near(s2["t"], s1["t"]),
        "drop_updatesModelAnchor": mod1["anchorMoved"] is True and same_cell(mod1["anchor"], exp_below),
        "drop_keepsChartCount": mod1["n"] == 2,
        "otherChartUntouched": mod1["aAnchor"] is False and near(A1["l"], A["l"]) and near(A1["t"], A["t"]),
        "besidePeer_snapsWithGap24": near(s3["l"] - A1["r"], 24) and near(s3["gv"], A1["r"] - setup["grid"]["l"]),
        "besidePeer_noVerticalGuide": s3["gh"] is None and near(s3["t"], target2["t"]),
        "besidePeer_dropped": "moving" not in s4["cls"] and near(s4["l"], s3["l"]) and near(s4["t"], s3["t"]),
        "besidePeer_offsetInCellSaved": same_cell(mod2["anchor"], exp_beside),
        "farFromEverything_doesNotSnap": "moving" in s5["cls"] and "snapped" not in s5["cls"] and s5["gv"] is None and s5["gh"] is None and near(s5["l"], s4["l"] - 200) and near(s5["t"], s4["t"] + 120),
        "escape_cancels": "moving" not in s6["cls"] and near(s6["l"], s4["l"]) and near(s6["t"], s4["t"]) and s6["hint"] is False,
        "escape_keepsModel": mod_after_escape["anchor"] == mod2["anchor"],
        "zoomed_snapsInSheetPixels": near(s7["l"], Az["l"]) and near(s7["t"] - Az["b"], 24 * 0.6) and "snapped" in s7["cls"] and near(s7["gv"], (Az["l"] - setup["grid"]["l"]) / 0.6),
        "zoomed_dropsAtSameCells": "moving" not in s8["cls"] and near(s8["l"], Az["l"]) and near(s8["t"] - Az2["b"], 24 * 0.6)
                                   and same_cell(mod3["anchor"], exp_below),
        "_s7": s7, "_s8": s8, "_model3": mod3, "_zoomTarget": targetZ, "_expected": {"below": exp_below, "beside": exp_beside, "chartASize": [A["w"], A["h"]]},
    })
    return out


@probe("chart_update")
def _():
    return TRY + DATA + r"""
const data = JSON.parse(JSON.stringify(base));
// 聚合用的数据（F–G 列）：部门重复出现，聚合后才能看出变化
[["部门", "人数"], ["甲", 10], ["乙", 20], ["甲", 30], ["乙", 40]].forEach((row, r) => row.forEach((v, c) => put(data, r, 5 + c, v)));
await S.loadSnapshot(mk(data, "原地改图", { sheetName: "数据" }), "原地改图.xlsx", null);
await sleep(900);
const models = async () => (await S.getSnapshot()).__charts;
const rect = (id) => { const r = document.querySelector(`.chart-box[data-chart-id="${id}"]`)?.getBoundingClientRect(); return r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] : null; };
// 图上“有颜色”的像素：占比（柱子多、折线少）和平均色（配色换了它就变）。文字和坐标轴是灰的，不计
const sig = (id) => { const cv = document.querySelector(`.chart-box[data-chart-id="${id}"] canvas`); if (!cv) return null; const g = cv.getContext("2d"); const d = g.getImageData(0, 0, cv.width, cv.height).data;
  let n = 0, tot = 0, r = 0, gr = 0, b = 0; for (let i = 0; i < d.length; i += 4) { tot++; const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]); if (mx - mn > 70) { n++; r += d[i]; gr += d[i + 1]; b += d[i + 2]; } }
  return { sat: Math.round(n / tot * 1000) / 1000, rgb: n ? [Math.round(r / n), Math.round(gr / n), Math.round(b / n)] : null }; };
// 建一张堆叠 + 平滑 + 数据标签 + 只画“销售额”的柱形图
const c1 = await S.runTask("chart-create", { range: "A1:D8", kind: "bar", title: "原图", valueCols: ["销售额"], stack: true, smooth: true, dataLabels: true, legend: "bottom" });
await sleep(1000);
const m0 = (await models()).find((c) => c.id === c1.id);
const before = { n: (await models()).length, anchor: c1.anchor, modelAnchor: JSON.stringify(m0.anchor), rect: rect(c1.id), series: m0.series.map((s) => s.name), grouping: m0.grouping, smooth: m0.series.every((s) => s.smooth === true), style: m0.style, sig: sig(c1.id) };
// 1) 只改类型
const u1 = await S.runTask("chart-update", { id: c1.id, kind: "line" });
await sleep(900);
const m1 = (await models()).find((c) => c.id === c1.id);
const after1 = { n: (await models()).length, kind: m1.kind, series: m1.series.map((s) => s.name + ":" + s.type), grouping: m1.grouping, smooth: m1.series.every((s) => s.smooth === true), labels: m1.style.dataLabels, legend: m1.style.legend, title: m1.title, anchor: JSON.stringify(m1.anchor), rect: rect(c1.id), sig: sig(c1.id) };
// 2) 改堆叠、标题、虚线（类型不变）
const u2 = await S.runTask("chart-update", { id: c1.id, stack: false, dashed: true, title: "改成不堆叠" });
const m2 = (await models()).find((c) => c.id === c1.id);
await sleep(900);
const sig2 = sig(c1.id);
// 3) 只改外观：配色要真的换颜色
const u3 = await S.runTask("chart-update", { id: c1.id, palette: "warm", legend: "right", dataLabels: false });
await sleep(1000);
const m3 = (await models()).find((c) => c.id === c1.id);
const after3 = { kind: m3.kind, series: JSON.stringify(m3.series.map((s) => s.values)), colors: m3.style.colors, palette: m3.style.palette, legend: m3.style.legend, labels: m3.style.dataLabels, title: m3.title, sig: sig(c1.id) };
// 4) 换范围：按新范围重新选列
const u4 = await S.runTask("chart-update", { id: c1.id, range: "A1:C8" });
const m4 = (await models()).find((c) => c.id === c1.id);
// 4b) 聚合：平均值 / 求和 / 关掉（部门重复出现，聚合后类别合并）
const c3 = await S.runTask("chart-create", { range: "F1:G5", kind: "bar", title: "聚合" });
await sleep(600);
const v0 = (await models()).find((c) => c.id === c3.id).series[0].values;
const a1 = await S.runTask("chart-update", { id: c3.id, aggregate: "avg" });
const v1 = (await models()).find((c) => c.id === c3.id).series[0];
const a2 = await S.runTask("chart-update", { id: c3.id, aggregate: "sum" });
const v2 = (await models()).find((c) => c.id === c3.id).series[0];
const a3 = await S.runTask("chart-update", { id: c3.id, kind: "line" });
const v3 = (await models()).find((c) => c.id === c3.id);
const a4 = await S.runTask("chart-update", { id: c3.id, aggregate: false });
const v4 = (await models()).find((c) => c.id === c3.id).series[0].values;
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
// 5) 再建一张；不带 id 时改的是最近的那张
const c2 = await S.runTask("chart-create", { range: "A1:C8", kind: "pie", title: "饼图" });
const u5 = await S.runTask("chart-update", { kind: "doughnut", title: "最近的图" });
// 6) 堆叠的图改成饼图：不把堆叠带过去
const u6 = await S.runTask("chart-update", { id: c2.id, kind: "bar", stack: true });
const u7 = await S.runTask("chart-update", { id: c2.id, kind: "pie" });
const m7 = (await models()).find((c) => c.id === c2.id);
// 7) 导入的图也能原地改；改过之后标记为“已编辑”
const snap = await S.getSnapshot();
const src = snap.__charts.find((c) => c.id === c1.id);
snap.__charts.push({ ...JSON.parse(JSON.stringify(src)), id: "imp-1", title: "导入的图", kind: "bar", grouping: "clustered", source: "imported", edited: undefined, series: src.series.map((s) => ({ ...s, type: "bar" })) });
await S.loadSnapshot(snap, "原地改图.xlsx", null);
await sleep(1200);
const u8 = await S.runTask("chart-update", { id: "imp-1", kind: "line" });
const m8 = (await models()).find((c) => c.id === "imp-1");
// 8) 报错：找不到 id；配色名不对
const e1 = await tryIt(() => S.runTask("chart-update", { id: "no-such-chart", kind: "line" }));
const e2 = await tryIt(() => S.runTask("chart-update", { id: c1.id, palette: "rainbow" }));
const e3 = await tryIt(() => S.runTask("chart-create", { range: "A1:D8", kind: "bar", palette: "neon" }));
const nBefore = (await models()).length;
const e4 = await tryIt(() => S.runTask("chart-create", { range: "J1:L8", kind: "bar", title: "空区域" }));
const l1 = await S.runTask("chart-list", {});
const mine = (await models()).find((c) => c.id === c1.id);
return {
  startsAsExpected: before.n === 1 && before.grouping === "stacked" && before.smooth === true && before.style.dataLabels === true && JSON.stringify(before.series) === JSON.stringify(["销售额"]),
  kindOnly_sameIdAndPosition: u1.id === c1.id && u1.anchor === c1.anchor && after1.n === 1 && after1.anchor === before.modelAnchor && JSON.stringify(after1.rect) === JSON.stringify(before.rect),
  kindOnly_kindChanged: u1.kind === "line" && after1.kind === "line" && after1.series.length === 1 && after1.series[0] === "销售额:line",
  kindOnly_keepsStackSmoothSeriesLook: after1.grouping === "stacked" && after1.smooth === true && after1.labels === true && after1.legend === "bottom" && after1.title === "原图",
  kindOnly_returnsState: u1.state.series.length === 1 && u1.state.series[0] === "销售额" && u1.state.stacked === true && u1.state.seriesStyle.smooth === true && String(u1.hint).includes("原地"),
  kindOnly_repainted: before.sig.sat > 0.05 && after1.sig.sat < before.sig.sat * 0.6,
  stackFalse_reallyUnstacks: u2.state.stacked === false && m2.grouping === "clustered",
  stackTitleDashed: m2.title === "改成不堆叠" && m2.series.length > 0 && m2.series.every((s) => s.dashed === true) && m2.kind === "line" && m2.series.every((s) => s.smooth === true),
  lookOnly_keepsData: after3.kind === "line" && after3.series === JSON.stringify(m2.series.map((s) => s.values)) && after3.title === "改成不堆叠",
  lookOnly_appliesLegendAndLabels: after3.legend === "right" && after3.labels === false,
  palette_defaultWasBlue: sig2.rgb?.[2] > sig2.rgb?.[0] && sig2.sat > 0,
  palette_warmIsRedNow: after3.sig.rgb?.[0] > after3.sig.rgb?.[2] && after3.sig.sat > 0,
  palette_modelHasColors: after3.palette === "warm" && Array.isArray(after3.colors) && after3.colors[0].toLowerCase() === "#e76f51" && u3.state.style.palette === "warm",
  rangeChange: u4.range === "A1:C8" && m4.range.endCol === 2 && u4.state.series.length === 2,
  aggregate_byName: JSON.stringify(v0) === JSON.stringify([10, 20, 30, 40]) && a1.state.aggregate === "avg" && JSON.stringify(v1.values) === JSON.stringify([20, 30]) && JSON.stringify(v1.categories) === JSON.stringify(["甲", "乙"]),
  aggregate_changeFunc: a2.state.aggregate === "sum" && JSON.stringify(v2.values) === JSON.stringify([40, 60]),
  aggregate_keptOnKindChange: a3.state.aggregate === "sum" && v3.aggregateFunc === "sum" && JSON.stringify(v3.series[0].values) === JSON.stringify([40, 60]) && v3.kind === "line",
  aggregate_off: a4.state.aggregate === "off" && JSON.stringify(v4) === JSON.stringify([10, 20, 30, 40]),
  noId_updatesLatest: u5.id === c2.id && u5.kind === "doughnut" && m7.title === "最近的图",
  pie_dropsStacking: u6.state.stacked === true && u7.kind === "pie" && m7.kind === "pie" && m7.grouping !== "stacked",
  importedChart_updatesInPlace: u8.id === "imp-1" && u8.kind === "line" && m8.kind === "line" && m8.edited === true && m8.source === "imported",
  firstChartUntouchedByOthers: mine.kind === "line" && mine.title === "改成不堆叠",
  badId_refuses: !e1.ok && e1.e.includes("找不到图表「no-such-chart」"),
  badPalette_refusesWithValidNames: !e2.ok && e2.e.includes("配色「rainbow」不存在") && e2.e.includes("office | warm | cool | mono") && !e3.ok && e3.e.includes("配色「neon」不存在"),
  emptyRange_refusesInsteadOfBlankChart: !e4.ok && e4.e.includes("区域 J1:L8 里没有可画的数值") && e4.e.includes("是空的") && (await models()).length === nBefore,
  stillListedWithSameId: Array.isArray(l1.charts) && l1.charts.some((c) => c.id === c1.id) && l1.charts.some((c) => c.id === "imp-1"),
  boxesMatchModels: document.querySelectorAll(".chart-box").length === (await models()).length,
  _raw: { before: { anchor: before.anchor, rect: before.rect, sig: before.sig }, after1, sig2, after3, u4: { range: u4.range, state: u4.state }, agg: [v1.values, v2.values, v3.series[0].values, v4], u2: u2.state, u5: u5.id, u7: u7.kind, e1: e1.ok ? "ok" : e1.e, e2: e2.ok ? "ok" : e2.e, e4: e4.ok ? "ok（不应该成功）" : e4.e, n: (await models()).length, kinds: (await models()).map((c) => c.kind) },
};
"""


@probe("screenshot_zoom")
def _():
    return TRY + r"""
const cells = {};
const put = (r, c, v) => { (cells[r] = cells[r] || {})[c] = C(v, typeof v === "string" ? { t: 1 } : {}); };
for (let r = 0; r < 80; r++) for (let c = 0; c < 30; c++) put(r, c, r === 0 ? "列" + (c + 1) : r * (c + 1));
await S.loadSnapshot(mk(cells, "缩放截图", { sheetName: "S", cols: 200, rows: 400 }), "缩放截图.xlsx", null);
await sleep(900);
const sh = api.getActiveWorkbook().getActiveSheet();
const st = () => sh.getScrollState(); const z = () => sh.getZoom();
const vis = () => { const v = sh.getVisibleRange(); return v?.getRange?.() ?? v; };
const parse = (a1) => (/^[A-Z]+\d+:[A-Z]+\d+$/.test(a1 ?? "") ? a1 : null);
const rowNum = (s) => +s.replace(/[A-Z]/g, "");
const colNum = (s) => { let n = 0; for (const ch of s.replace(/\d/g, "")) n = n * 26 + ch.charCodeAt(0) - 64; return n; };
const rowsOf = (a1) => a1 ? rowNum(a1.split(":")[1]) - rowNum(a1.split(":")[0]) + 1 : null;
const colsOf = (a1) => a1 ? colNum(a1.split(":")[1]) - colNum(a1.split(":")[0]) + 1 : null;
// 截图里“有内容”的像素占比（全白就是 0）
const ink = async (dataUrl) => { const img = new Image(); img.src = dataUrl; await img.decode(); const cv = document.createElement("canvas"); cv.width = img.width; cv.height = img.height; const g = cv.getContext("2d"); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, cv.width, cv.height).data; let n = 0, tot = 0; for (let i = 0; i < d.length; i += 16) { tot++; const lum = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000; if (lum < 235) n++; } return { w: img.width, h: img.height, ratio: Math.round(n / tot * 1000) / 1000 }; };
sh.scrollToCell(12, 5, 0); await sleep(600);
// 再挪十几个像素，让滚动停在格子中间（恢复滚动位置要能回到这种“不是整数格”的位置）
S.setScroll(528.4, 301.7);
await sleep(700);
const st0 = st(), z0 = z();
const base = vis();
const shot = (args) => S.agentRun("screenshot", args);
const same = (a, b) => a.sheetViewStartRow === b.sheetViewStartRow && a.sheetViewStartColumn === b.sheetViewStartColumn && Math.abs(a.offsetX - b.offsetX) < 0.51 && Math.abs(a.offsetY - b.offsetY) < 0.51;
const trail = [];
const s1 = await shot({ zoom: 0.5 });  trail.push({ z: z(), same: same(st(), st0) });
const s2 = await shot({ zoom: 2 });    trail.push({ z: z(), same: same(st(), st0) });
const s3 = await shot({ zoom: "fit" }); trail.push({ z: z(), same: same(st(), st0) });
const s4 = await shot({ zoom: 0.05 }); trail.push({ z: z(), same: same(st(), st0) });
const s5 = await shot({ zoom: 9 });    trail.push({ z: z(), same: same(st(), st0) });
const s6 = await shot({ zoom: "abc" }); trail.push({ z: z(), same: same(st(), st0) });
const s7 = await shot({});             trail.push({ z: z(), same: same(st(), st0) });
const fail = await tryIt(() => shot({ target: "chart", id: "no-such-chart", zoom: 0.6 })); trail.push({ z: z(), same: same(st(), st0) });
const plain = await shot({});
const i1 = await ink(s1.image), i2 = await ink(s2.image), i3 = await ink(s3.image), i0 = await ink(plain.image);
// 图表图层要跟着缩放走：换一张小表建图（数据在 A–C，图锚在 E1），量它在各个比例下的屏幕位置，并用“单元格命中”确认它始终压在 E1 上
const small = {};
[["月份", "销量", "利润"], ...Array.from({ length: 7 }, (_, i) => [`${i + 1}月`, 10 + i * 3, 5 + i * 2])].forEach((row, r) => row.forEach((v, c) => { (small[r] = small[r] || {})[c] = C(v, typeof v === "string" ? { t: 1 } : {}); }));
await S.loadSnapshot(mk(small, "缩放时的图", { sheetName: "S", cols: 200, rows: 400 }), "缩放时的图.xlsx", null);
await sleep(900);
const sh2 = api.getActiveWorkbook().getActiveSheet();
const c = await S.runTask("chart-create", { range: "A1:C8", kind: "bar", title: "缩放时的图" });
await sleep(1000);
const grid = document.querySelector(".grid-wrap").getBoundingClientRect();
const measure = async (zz) => { sh2.zoom(zz); await sleep(900); const r = document.querySelector(`.chart-box[data-chart-id="${c.id}"]`).getBoundingClientRect();
  const out = { l: r.left - grid.left, t: r.top - grid.top, w: r.width, h: r.height, cell_tl: S.companion.cellAt(r.left + 4, r.top + 4), cell_br: S.companion.cellAt(r.right - 4, r.bottom - 4) }; return out; };
const lay1 = await measure(1), lay06 = await measure(0.6), lay15 = await measure(1.5), lay04 = await measure(0.4);
await measure(1); await sleep(400);
sh2.scrollToCell(0, 0, 0); await sleep(600);
const zA = z(), stA = st();
const ch1 = await shot({ target: "chart", id: c.id }); const ic1 = await ink(ch1.image);
const ch06 = await shot({ target: "chart", id: c.id, zoom: 0.6 }); const ic06 = await ink(ch06.image);
const ch15 = await shot({ target: "chart", id: c.id, zoom: 1.5 }); const ic15 = await ink(ch15.image);
await sleep(500);
const restoredAfterChartShots = z() === zA && same(st(), stA);
const r1 = parse(s1.zoom?.shown), r2 = parse(s2.zoom?.shown), r3 = parse(s3.zoom?.shown);
const baseRows = base.endRow - base.startRow + 1, baseCols = base.endColumn - base.startColumn + 1;
const cell = (x) => (x && typeof x === "object") ? `${x.row},${x.col}` : String(x);
const tl = cell(lay1.cell_tl), br = cell(lay1.cell_br);
const scaleOk = (m, k) => [m.l / k, m.t / k, m.w / k, m.h / k].every((v, i) => Math.abs(v - [lay1.l, lay1.t, lay1.w, lay1.h][i]) < 2);
return {
  baseline_zoomWas1: z0 === 1,
  baseline_notAllVisibleAt100: baseRows < 80 && baseCols < 30,
  baseline_scrolledToMiddle: st0.sheetViewStartRow === 12 && st0.sheetViewStartColumn === 6,
  scrollStoppedMidCell: (st0.offsetX % 1 !== 0 && st0.offsetX > 0) || (st0.offsetY % 1 !== 0 && st0.offsetY > 0),
  zoomOut_isHalf: s1.zoom?.ratio === 0.5 && s1.zoom.previous === 1,
  zoomOut_showsMoreCells: !!r1 && rowsOf(r1) > baseRows && colsOf(r1) > baseCols,
  zoomIn_isAllowed: s2.zoom?.ratio === 2,
  zoomIn_showsFewerCells: !!r2 && rowsOf(r2) < baseRows,
  fit_showsWholeUsedArea: s3.zoom?.fit === "已用区域完整在截图里" && s3.zoom.ratio >= 0.4 && s3.zoom.ratio < 1 && !!r3 && rowsOf(r3) >= 80 && colsOf(r3) >= 30,
  clampedLow: s4.zoom?.ratio === 0.4, clampedHigh: s5.zoom?.ratio === 2.5,
  garbage_noZoom: s6.zoom === undefined && s6.target === "viewport", noZoomArg_noZoomField: s7.zoom === undefined,
  alwaysRestoredExactly: trail.length === 8 && trail.every((t) => t.z === z0 && t.same),
  restoredEvenWhenToolFails: !fail.ok && trail[7].z === z0 && trail[7].same,
  restoredAfterChartShots: restoredAfterChartShots,
  imagesNotBlank: [i1, i2, i3, i0].every((i) => i.w > 300 && i.h > 200 && i.ratio > 0.02),
  noteTellsRatioAndRestore: String(s1.zoom.note).includes("0.5") && String(s1.zoom.note).includes("恢复"),
  chartLayer_at100_coversE1: tl === "0,4",
  chartLayer_at100_bottomRightCell: br !== "0,5" && br !== "null",
  chartLayer_scalesWithZoom: scaleOk(lay06, 0.6) && scaleOk(lay15, 1.5) && scaleOk(lay04, 0.4),
  chartLayer_staysOnSameCells: [lay06, lay15, lay04].every((m) => cell(m.cell_tl) === tl && cell(m.cell_br) === br),
  chartShot_byId: ch1.target === "chart" && ic1.ratio > 0.03,
  chartShot_zoomedOutNotBlank: ch06.target === "chart" && ch06.zoom?.ratio === 0.6 && ic06.ratio > ic1.ratio * 0.5 && ic06.w < ic1.w,
  chartShot_zoomedInNotBlank: ch15.target === "chart" && ch15.zoom?.ratio === 1.5 && ic15.ratio > ic1.ratio * 0.5 && ic15.w > ic1.w,
  _raw: { z0, st0, base: [baseRows, baseCols], s1: s1.zoom, s2: s2.zoom, s3: s3.zoom, s4: s4.zoom?.ratio, s5: s5.zoom?.ratio, trail, ink: { plain: i0, half: i1, double: i2, fit: i3 },
          chart: { lay1, lay06, lay15, lay04, ink1: ic1, ink06: ic06, ink15: ic15, w: [ch1.width, ch06.width, ch15.width] }, fail: fail.ok ? "ok" : fail.e },
};
"""


# 1x1 的 PNG（透明），给“模拟正式版”探针放到快照 __images 里用
TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="


@probe("no_hook_follow")
def _(send, ev):
    """模拟正式构建：建好图 / 图后删掉 window.__SHEETPI__（正式包没有它），图层也要跟随滚动和缩放。
    钩子删掉后 harness 的 PRELUDE（const api = S.api）会抛错，所以这组里全部用不带 PRELUDE 的裸表达式。"""
    # 1) 带钩子建图 + 放图：图锚在 E1（480x288），图片在它下方（E23 起），都在首屏里
    setup = ev(js((DATA + r"""
await S.loadSnapshot(mk(JSON.parse(JSON.stringify(base)), "模拟正式版", { sheetName: "数据", rows: 400, cols: 60 }), "模拟正式版.xlsx", null);
await sleep(900);
const c = await S.runTask("chart-create", { range: "A1:D8", kind: "bar", title: "跟随" });
await sleep(900);
const snap = await S.getSnapshot();
const ch = snap.__charts.find((x) => x.id === c.id);
ch.anchor = { col: 4, row: 0, colOff: 0, rowOff: 0, width: 480, height: 288 };
snap.__images = [{ sheetId: "s1", base64: "__TINY_PNG__", extension: "png",
  range: { tl: { nativeCol: 4, nativeColOff: 0, nativeRow: 22, nativeRowOff: 0 }, br: { nativeCol: 10, nativeColOff: 0, nativeRow: 34, nativeRowOff: 0 } } }];
await S.loadSnapshot(snap, "模拟正式版.xlsx", null);
await sleep(1400);
const grid = document.querySelector(".grid-wrap").getBoundingClientRect();
const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
const cvs = [...document.querySelectorAll("#univer-container canvas")].map((x) => x.getBoundingClientRect()).filter((r) => r.width > 100 && r.height > 100).sort((a, b) => b.width * b.height - a.width * a.height)[0];
return { id: c.id, chart: rect(".chart-box"), image: rect(".sheet-image"), grid: { l: grid.left, t: grid.top }, canvas: { l: cvs.left, t: cvs.top, w: cvs.width, h: cvs.height }, zoom: api.getActiveWorkbook().getActiveSheet().getZoom() };
""").replace("__TINY_PNG__", TINY_PNG)))
    c0, i0, grid, cvs = setup["chart"], setup["image"], setup["grid"], setup["canvas"]
    out = {"_setup": setup}

    def rects():
        return ev(r"""(() => {
          const g = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; };
          return { chart: g(".chart-box"), image: g(".sheet-image") };
        })()""")

    def poll(expr, cond, timeout=8.0):
        deadline = time.time() + timeout
        last = None
        while time.time() < deadline:
            last = ev(expr)
            if cond(last):
                return True, last
            time.sleep(0.2)
        return False, last

    def wheel(dy, n=8):
        for _ in range(n):
            send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": cvs["l"] + cvs["w"] / 2, "y": cvs["t"] + cvs["h"] / 2, "deltaX": 0, "deltaY": dy})
            time.sleep(0.12)

    def zoom_input(percent):
        z = ev(r"""(() => { const i = [...document.querySelectorAll('.univer-container footer input')]; const r = i[i.length - 1].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()""")
        for t in ("mousePressed", "mouseReleased"):
            send("Input.dispatchMouseEvent", {"type": t, "x": z["x"], "y": z["y"], "button": "left", "buttons": 1, "clickCount": 3})
        time.sleep(0.4)
        send("Input.insertText", {"text": str(percent)})
        time.sleep(0.2)
        send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 13})
        send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 13})

    near = lambda a, b, tol=2.01: a is not None and b is not None and abs(a - b) <= tol

    # 2) 删掉调试钩子（正式包里没有它），确认真的没了
    ev("window.__SHEETPI_BACKUP__ = window.__SHEETPI__; delete window.__SHEETPI__; true")
    out["deleted_hook_isGone"] = ev("typeof window.__SHEETPI__ === 'undefined'") is True

    # 3) 滚轮往下滚：图表和图片跟着上移（left 基本不动），两者位移一致；滚回去回到原位（±2 像素）
    wheel(240)
    ok_down, rd = poll("(function(){ const g = document.querySelector('.chart-box'); return g ? g.getBoundingClientRect().top : null })()",
                       lambda t: t is not None and t < c0["t"] - 50)
    out["_afterDown"] = rd
    r_down = rects()
    out["chart_followsScrollDown"] = bool(ok_down and near(r_down["chart"]["l"], c0["l"]))
    out["image_followsScrollDown"] = bool(i0 and r_down["image"] and r_down["image"]["t"] < i0["t"] - 50 and near(r_down["image"]["l"], i0["l"]))
    out["chartAndImage_moveTogether"] = bool(ok_down and i0 and r_down["image"] and r_down["image"]["t"] < i0["t"] - 50 and near((c0["t"] - r_down["chart"]["t"]) - (i0["t"] - r_down["image"]["t"]), 0, 2.01))
    wheel(-240)
    ok_back, rt = poll("(function(){ const g = document.querySelector('.chart-box'); return g ? g.getBoundingClientRect().top : null })()",
                       lambda t: t is not None and abs(t - c0["t"]) <= 2)
    r_back = rects()
    # 回到原位的断言以“滚下去时真的动过”为前提：没动过时“没动”不算通过
    out["scrollBack_chartBackWithin2px"] = bool(ok_down and ok_back and near(r_back["chart"]["l"], c0["l"]) and near(r_back["chart"]["t"], c0["t"]))
    out["scrollBack_imageBackWithin2px"] = bool(ok_down and i0 and r_back["image"] and near(r_back["image"]["t"], i0["t"]) and near(r_back["image"]["l"], i0["l"]))

    # 4) 底栏缩放控件缩到 80%：宽高变 0.8 倍（±2 像素），左上角仍压在原锚点（相对表格原点的坐标也变 0.8 倍）
    zoom_input(80)
    ok_z, _ = poll("(function(){ const g = document.querySelector('.chart-box'); return g ? g.getBoundingClientRect().width : null })()",
                   lambda w: w is not None and w < c0["w"] - 10)
    r_z = rects()
    out["_zoom80"] = r_z
    cz, iz = r_z["chart"], r_z["image"]
    out["zoom80_chartScalesTo8of10"] = bool(ok_z and near(cz["w"], c0["w"] * 0.8) and near(cz["h"], c0["h"] * 0.8))
    out["zoom80_chartTopLeftOnAnchor"] = bool(near(cz["l"] - grid["l"], (c0["l"] - grid["l"]) * 0.8) and near(cz["t"] - grid["t"], (c0["t"] - grid["t"]) * 0.8))
    out["zoom80_imageScalesTo8of10"] = bool(i0 and iz and near(iz["w"], i0["w"] * 0.8) and near(iz["h"], i0["h"] * 0.8))
    out["zoom80_imageTopLeftOnAnchor"] = bool(i0 and iz and near(iz["l"] - grid["l"], (i0["l"] - grid["l"]) * 0.8) and near(iz["t"] - grid["t"], (i0["t"] - grid["t"]) * 0.8))

    # 5) 缩回 100%，把钩子放回去
    zoom_input(100)
    ok_r, _ = poll("(function(){ const g = document.querySelector('.chart-box'); return g ? g.getBoundingClientRect().width : null })()",
                   lambda w: w is not None and abs(w - c0["w"]) <= 2)
    out["zoomBack_sizeRestored"] = bool(ok_z and ok_r)
    ev("window.__SHEETPI__ = window.__SHEETPI_BACKUP__; delete window.__SHEETPI_BACKUP__; true")
    out["hook_restored"] = ev("typeof window.__SHEETPI__ === 'object' && typeof window.__SHEETPI__.api === 'object'") is True
    return out


class DialogGuard:
    """探针运行中不应该有对话框弹出：有就记下来并关掉（否则页面被卡住，后面的调用全部超时）。"""

    def __init__(self):
        self.seen = []
        self.sess = None

    def install(self, sess):
        self.sess = sess
        sess.on_event = self.on_event

    def on_event(self, msg):
        if msg.get("method") == "Page.javascriptDialogOpening":
            p = msg.get("params", {})
            self.seen.append(f"{p.get('type')}: {str(p.get('message'))[:200]} @ {str(p.get('url'))[-60:]}")
            try:
                self.sess.send("Page.handleJavaScriptDialog", {"accept": False})
            except Exception as e:  # noqa: BLE001
                self.seen.append(f"关闭失败 {e}")


if __name__ == "__main__":
    guard = DialogGuard()
    _orig_open = None
    import harness
    _orig_launch = harness.launch_chrome

    def _launch(*a, **k):
        chrome, sess = _orig_launch(*a, **k)
        guard.install(sess)
        sess.send("Page.enable")
        return chrome, sess

    harness.launch_chrome = _launch
    results = run(PROBES, window_size="2200,1500")
    if guard.seen:
        print("⚠ 探针运行中弹出过对话框（已自动关闭）：")
        for x in guard.seen:
            print("   ", x)
    bad, total = failed_flags(results)
    if guard.seen:
        bad.append(f"unexpectedDialogs: {guard.seen[0]}")
    print(f"\n===== {total} 项断言通过，{len(bad)} 项失败 =====")
    for b in bad:
        print("  ✗", b)
    sys.exit(1 if bad else 0)
