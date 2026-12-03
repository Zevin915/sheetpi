#!/usr/bin/env python3
"""新建图表默认大小随表格可视区域变化的探针（2026-11-27 用户反馈：新建图太大，720×420 占了小屏可视高度近八成）。

运行（dev server 在 5188；主浏览器 1440×900，另起一个 1900×1100 的窗口做对比）：
    SHEETPI_URL=http://localhost:5188/ .venv/bin/python3 audit-tools/probes/chart_size_probe.py
结果里每个布尔值都是断言（true = 通过）；有 false 或 PROBE_ERROR 时退出码为 1。以 _ 开头的键是原始数据。

覆盖：
    size_ai_ui        AI 建的图和界面向导建的图：模型 anchor 宽高 = 页面实测可视区域按公式
                      （chartLayout.defaultChartSize：宽 42% / 高 58%，屏幕夹 320×210~900×540，
                      除以缩放，表上夹 240×160~1400×900）算出的值，误差 ≤ 2 像素；两者大小相同；
                      图完整落在表格可视区域内
    size_zoom_50      缩放到 50% 再建：表上大小 = 屏幕目标 ÷ 0.5（屏幕上占的比例不随缩放变）；图仍完整可见
    size_other_window 换 1900×1100 窗口另起浏览器：大小跟着可视区域变（且 ≠ 1440 窗口的 605×369）；完整可见
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run, failed_flags, js, launch_chrome, dispose  # noqa: E402

TRY = "const tryIt = (p) => Promise.resolve().then(() => p()).then((r) => ({ ok: true, r }), (e) => ({ ok: false, e: String(e?.message ?? e) }));"

DATA = r"""
const put = (cells, r, c, v) => { (cells[r] = cells[r] || {})[c] = C(v, typeof v === "string" ? { t: 1 } : {}); };
const base = {};
["月份", "广告投入", "销售额", "利润"].forEach((h, c) => put(base, 0, c, h));
for (let r = 1; r <= 7; r++) { put(base, r, 0, r + "月"); put(base, r, 1, 10 + r * 3); put(base, r, 2, 50 + r * 7); put(base, r, 3, 5 + r * 2); }
"""

# expectedSize 和 src/chartLayout.ts 的 defaultChartSize 是同一个公式（探针独立实现：一边改了另一边会红）
EXPECT = r"""
const expectedSize = (viewW, viewH, zoom) => {
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  if (![viewW, viewH, zoom].every((n) => Number.isFinite(n)) || viewW <= 0 || viewH <= 0 || zoom <= 0) return { width: 640, height: 380 };
  return { width: Math.round(clamp(clamp(viewW * 0.42, 320, 900) / zoom, 240, 1400)),
           height: Math.round(clamp(clamp(viewH * 0.58, 210, 540) / zoom, 160, 900)) };
};
const viewInfo = () => { const el = document.getElementById("univer-container") || document.querySelector(".grid-wrap");
  const r = el.getBoundingClientRect(); return { w: r.width, h: r.height, via: el.id === "univer-container" ? "univer-container" : "grid-wrap" }; };
const near2 = (a, b) => Math.abs(a - b) <= 2;
const waitFor = async (fn, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = fn(); if (v) return true; } catch {} await sleep(150); } return false; };
const models = async () => (await S.getSnapshot()).__charts;
const fresh = async (name) => { await S.loadSnapshot(mk(JSON.parse(JSON.stringify(base)), name, { sheetName: "数据" }), name + ".xlsx", null); await sleep(900);
  api.getActiveWorkbook().getActiveSheet().scrollToCell?.(0, 0, 0); await sleep(400); };
// 图框完整落在表格可视区域内（网格容器）
const insideGrid = (id) => { const b = document.querySelector(`.chart-box[data-chart-id="${id}"]`)?.getBoundingClientRect();
  const g = document.querySelector(".grid-wrap").getBoundingClientRect();
  return { ok: !!b && b.width > 0 && b.height > 0 && b.left >= g.left - 1 && b.top >= g.top - 1 && b.right <= g.right + 1 && b.bottom <= g.bottom + 1,
           box: b ? [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)] : null, grid: [Math.round(g.width), Math.round(g.height)] }; };
"""

UI_INSERT = r"""
const uiInsert = async () => { const sh = api.getActiveWorkbook().getActiveSheet(); sh.setActiveRange?.(sh.getRange(0, 0, 8, 4)); await sleep(400);
  document.querySelector('button[title^="插入图表"]')?.click();
  const opened = await waitFor(() => document.querySelector(".chart-modal"), 5000); await sleep(500);
  const btn = [...document.querySelectorAll(".chart-modal button")].find((b) => b.textContent.trim() === "插入图表");
  if (!btn) return { opened, clicked: false, created: false };
  const n0 = (await models()).length;          // 点之前记张数（点击处理是同步的，之后数就晚了）
  btn.click();
  const created = await waitFor(async () => (await models()).length > n0 && !document.querySelector(".chart-modal"), 6000);
  return { opened, clicked: true, created };
};
"""


@probe("size_ai_ui")
def _():
    return TRY + DATA + EXPECT + UI_INSERT + r"""
const out = {};
// 1) AI 建的图：大小 = 实测可视区域按公式算出的值；完整可见
await fresh("尺寸AI");
const v = viewInfo(); const sh = api.getActiveWorkbook().getActiveSheet(); const z = sh.getZoom();
const exp = expectedSize(v.w, v.h, z);
const c1 = await S.runTask("chart-create", { range: "A1:D8", kind: "bar", title: "AI 的图" });
await waitFor(async () => !!document.querySelector(`.chart-box[data-chart-id="${c1.id}"]`), 6000); await sleep(600);
const m1 = (await models()).find((c) => c.id === c1.id);
const vis1 = insideGrid(c1.id);
out.zoomIs1 = z === 1;
out.viewMeasured = v.via === "univer-container" && v.w > 800 && v.h > 300;
out.ai_sizeMatchesFormula = near2(m1.anchor.width, exp.width) && near2(m1.anchor.height, exp.height);
out.ai_returnMatchesAnchor = near2(c1.width, m1.anchor.width) && near2(c1.height, m1.anchor.height);
out.ai_fullyVisible = vis1.ok;
// 2) 界面向导建的图：大小和 AI 的一样
await fresh("尺寸UI");
const v2 = viewInfo(); const exp2 = expectedSize(v2.w, v2.h, api.getActiveWorkbook().getActiveSheet().getZoom());
const u = await uiInsert();
const all = await models(); const m2 = all[all.length - 1];
const vis2 = m2 ? insideGrid(m2.id) : { ok: false };
out.ui_insertWorked = u.opened && u.clicked && u.created === true && all.length === 1;
out.ui_sizeMatchesFormula = !!m2 && near2(m2.anchor.width, exp2.width) && near2(m2.anchor.height, exp2.height);
out.ui_sameAsAi = !!m2 && near2(m2.anchor.width, exp.width) && near2(m2.anchor.height, exp.height);
out.ui_fullyVisible = vis2.ok;
return {
  zoomIs1: out.zoomIs1, viewMeasured: out.viewMeasured,
  ai_sizeMatchesFormula: out.ai_sizeMatchesFormula, ai_returnMatchesAnchor: out.ai_returnMatchesAnchor, ai_fullyVisible: out.ai_fullyVisible,
  ui_insertWorked: out.ui_insertWorked, ui_sizeMatchesFormula: out.ui_sizeMatchesFormula, ui_sameAsAi: out.ui_sameAsAi, ui_fullyVisible: out.ui_fullyVisible,
  _raw: { ...out, view: v, expected: exp, expectedUi: exp2, aiAnchor: m1?.anchor, uiAnchor: m2?.anchor, vis1, vis2 },
};
"""


@probe("size_zoom_50")
def _():
    return TRY + DATA + EXPECT + r"""
const out = {};
await fresh("尺寸缩放");
const sh = api.getActiveWorkbook().getActiveSheet();
const v = viewInfo();
sh.zoom(0.5); await sleep(900);
const z = sh.getZoom();
const exp = expectedSize(v.w, v.h, z);   // 屏幕目标不变，除以 0.5 → 表上像素翻倍（未触顶时）
const c1 = await S.runTask("chart-create", { range: "A1:D8", kind: "bar", title: "50% 的图" });
await waitFor(async () => !!document.querySelector(`.chart-box[data-chart-id="${c1.id}"]`), 6000); await sleep(600);
const m1 = (await models()).find((c) => c.id === c1.id);
const vis = insideGrid(c1.id);
const screenW = m1.anchor.width * z, screenH = m1.anchor.height * z;   // 图在屏幕上实际占的
out.zoomIsHalf = z === 0.5;
out.zoomed_sizeIsScreenTargetOverZoom = near2(m1.anchor.width, exp.width) && near2(m1.anchor.height, exp.height);
// 屏幕上占的比例和 100% 时几乎一样（屏幕目标没变）
out.zoomed_screenRatioStable = near2(screenW, Math.min(900, Math.max(320, v.w * 0.42))) && near2(screenH, Math.min(540, Math.max(210, v.h * 0.58)));
out.zoomed_fullyVisible = vis.ok;
sh.zoom(1); await sleep(500);
return {
  zoomIsHalf: out.zoomIsHalf,
  zoomed_sizeIsScreenTargetOverZoom: out.zoomed_sizeIsScreenTargetOverZoom,
  zoomed_screenRatioStable: out.zoomed_screenRatioStable,
  zoomed_fullyVisible: out.zoomed_fullyVisible,
  _raw: { ...out, view: v, zoom: z, expected: exp, anchor: m1?.anchor, vis },
};
"""


@probe("size_other_window")
def _(send, ev):          # 签名照 harness 约定（参数不用）：自己是另起的 1900×1100 浏览器
    chrome, sess = launch_chrome(prefix="chart-size-w1900", window_size="1900,1100")
    try:
        if not sess.open_app():
            return {"PROBE_ERROR": "1900×1100 窗口：页面未就绪（dev server 是否在跑？）"}
        return sess.ev(js(TRY + DATA + EXPECT + r"""
const out = {};
await fresh("尺寸大窗");
const v = viewInfo(); const sh = api.getActiveWorkbook().getActiveSheet(); const z = sh.getZoom();
const exp = expectedSize(v.w, v.h, z);
const c1 = await S.runTask("chart-create", { range: "A1:D8", kind: "bar", title: "大窗的图" });
await waitFor(async () => !!document.querySelector(`.chart-box[data-chart-id="${c1.id}"]`), 6000); await sleep(600);
const m1 = (await models()).find((c) => c.id === c1.id);
const vis = insideGrid(c1.id);
out.windowIs1900 = v.w > 1700 && v.h > 700;
out.otherWindow_sizeMatchesFormula = near2(m1.anchor.width, exp.width) && near2(m1.anchor.height, exp.height);
// 大小真的跟着窗口变（1440×900 窗口的期望值是 605×369）
out.otherWindow_differsFrom1440 = !(near2(m1.anchor.width, 605) && near2(m1.anchor.height, 369));
out.otherWindow_fullyVisible = vis.ok;
return {
  windowIs1900: out.windowIs1900,
  otherWindow_sizeMatchesFormula: out.otherWindow_sizeMatchesFormula,
  otherWindow_differsFrom1440: out.otherWindow_differsFrom1440,
  otherWindow_fullyVisible: out.otherWindow_fullyVisible,
  _raw: { ...out, view: v, zoom: z, expected: exp, anchor: m1?.anchor, vis },
};
"""))
    finally:
        dispose(sess)


if __name__ == "__main__":
    results = run(PROBES, window_size="1440,900")
    bad, total = failed_flags(results)
    print(f"\n===== {total} 项断言通过，{len(bad)} 项失败 =====")
    for b in bad:
        print("  ✗", b)
    sys.exit(1 if bad else 0)
