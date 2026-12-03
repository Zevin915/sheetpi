#!/usr/bin/env python3
"""AI 截图工具（screenshot）自检：截出来的图到底长什么样。

背景：2026-11-24 用真实模型测试时，模型三次描述截图“画面都是纯黑，看不到任何文字与图表”，
并且刚创建完图表就被告知“当前没有图表”。这里不经过模型，直接调用工具并把图片存成文件。

做法：造 4 行数据并创建一张图表 → 列出页面上所有画布 → 分别以 viewport / chart 为目标截图 →
保存图片；再对工具挑中的那张表格画布采样像素的透明度（透明背景导出成 JPEG 会变黑）。

运行（在 sheetpi 目录下；需要 dev server 已启动；不调用模型、不消耗额度）：
    .venv/bin/python3 audit-tools/probes/probe_screenshot.py
输出：audit-tools/.work/out/probe_screenshot/ 下的 result.json、viewport.jpg、chart_target.jpg
"""
import base64, json, os, sys
from pathlib import Path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import launch_chrome, dispose, js, WORK

OUT = WORK / "out" / "probe_screenshot"

BODY = r"""
const cells = { 0: { 0: C('月份'), 1: C('收入'), 2: C('增长率') } };
[['1月', 100, 5], ['2月', 120, 8], ['3月', 90, 6], ['4月', 150, 12]].forEach((r, i) => { cells[i + 1] = { 0: C(r[0]), 1: C(r[1]), 2: C(r[2]) }; });
const sh = await load(cells, 'ShotCheck');
const created = await S.runTask('chart-create', { sheet: 'Sheet1', range: 'A1:C5', kind: 'bar', title: '各月收入' });
await sleep(1800);
const canvases = [...document.querySelectorAll('canvas')].map((c) => {
  const r = c.getBoundingClientRect();
  return { insideUniver: !!c.closest('#univer-container'), parentClass: String(c.parentElement?.className ?? '').slice(0, 70), width: c.width, height: c.height,
    cssWidth: Math.round(r.width), cssHeight: Math.round(r.height), insideChartOverlay: !!c.closest('.chart-overlay') };
});
const chartLike = [...new Set([...document.querySelectorAll('[class*="chart"]')].map((e) => String(e.className).split(' ')[0]))].slice(0, 12);
const shot = async (target) => { try { const s = await S.agentRun('screenshot', { target, purpose: '探针' }); return { image: s.image, meta: { requested: target, actual: s.target, note: s.note ?? null, width: s.width, height: s.height } }; } catch (e) { return { image: null, meta: { requested: target, error: String(e && e.message || e) } }; } };
const sc = await shot('chart'); const sv = await shot('viewport');
// 图片本身的亮度统计：交给模型的图到底是不是黑的（透明背景导出成 JPEG 会变黑）
const stats = (dataUrl) => new Promise((resolve) => { const im = new Image(); im.onload = () => {
  const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.drawImage(im, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data; let sum = 0, black = 0, n = 0, gridBlack = 0, gridN = 0; const gridTop = Math.round(c.height * 0.08);
  for (let y = 0; y < c.height; y += 2) for (let x = 0; x < c.width; x += 2) { const i = (y * c.width + x) * 4; const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; sum += l; n++; if (l < 24) black++; if (y > gridTop) { gridN++; if (l < 24) gridBlack++; } }
  resolve({ width: c.width, height: c.height, meanLuminance: Math.round(sum / n), blackRatioInGridArea: +(gridBlack / gridN).toFixed(3) }); };
  im.onerror = () => resolve(null); im.src = dataUrl; });
const imageStats = { chartTarget: await stats(sc.image), viewport: await stats(sv.image) };
// 与工具相同的挑法：#univer-container 里面积最大的画布
const container = document.getElementById('univer-container');
const vc = [...container.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
const off = document.createElement('canvas'); off.width = vc.width; off.height = vc.height;
const g = off.getContext('2d'); g.drawImage(vc, 0, 0);
const alpha = [[5, 5], [40, 12], [120, 60], [300, 120], [600, 300]].map(([x, y]) => { const d = g.getImageData(x, y, 1, 1).data; return { x, y, rgba: [d[0], d[1], d[2], d[3]] }; });
const full = g.getImageData(0, 0, vc.width, vc.height).data; let opaque = 0; const n = vc.width * vc.height;
for (let i = 3; i < full.length; i += 4 * 97) if (full[i] !== 0) opaque++;          // 抽样约 1% 的像素
return {
  imageStats,
  chartCreated: created, chartOverlayCanvasCount: document.querySelectorAll('.chart-overlay canvas').length,
  canvases, chartLikeClasses: chartLike, shotChart: sc.meta, shotViewport: sv.meta,
  pickedUniverCanvas: { width: vc.width, height: vc.height }, pickedCanvasAlphaSamples: alpha,
  sampledOpaqueRatio: +(opaque / Math.ceil(n / 97)).toFixed(4),
  _images: { chart_target: sc.image, viewport: sv.image },
};
"""


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    chrome, sess = launch_chrome(prefix="probe_screenshot")
    try:
        if not sess.open_app():
            sys.exit("页面未就绪")
        out = sess.ev(js(BODY))
        images = out.pop("_images") or {}
        saved = {}
        for name, data_url in images.items():
            if not data_url:
                continue
            head, b64 = data_url.split(",", 1)
            p = OUT / f"{name}.jpg"
            p.write_bytes(base64.b64decode(b64))
            saved[name] = {"file": str(p), "bytes": p.stat().st_size, "dataUrlHead": head}
        out["savedImages"] = saved
        (OUT / "result.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
        print(json.dumps(out, ensure_ascii=False, indent=1))
    finally:
        dispose(sess)


if __name__ == "__main__":
    main()
