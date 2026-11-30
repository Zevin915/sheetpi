#!/usr/bin/env python3
"""布局矩阵：窗口尺寸 × 界面状态 × 主题，找“换了个窗口大小就出问题”的布局坑（2026-11-30）。

为什么要单独一个：visual_audit.py 把界面开得很全（228 个状态），但只在一个窗口尺寸下量；
用户点名“布局”——真实使用里窗口会被拖大拖小、桌面版还会按屏幕自动缩。这个探针专门扫尺寸。

做什么：
  对每个 尺寸 × 主题 组合，依次打开每个界面状态，量四类问题（复用 visual_audit 的 VA.layout）：
    truncated   被截断的文字（overflow hidden + scrollWidth > clientWidth）
    offscreen   跑出窗口的元素（不在可滚动容器里）
    small-target 小于 24×24 的点击目标
    overlap     互相重叠的按钮
  另加两类这个探针自己的检查：
    bar-overflow 工具栏 / 标题栏 / 标签栏 / 格式栏 / 公式栏自己横向溢出（内容宽 > 可视宽）
    key-hidden   关键按钮在这个尺寸下不可见（新建 + 、设置、帮助、机器人、表格容器）
  每个组合截图一张（默认开；--no-shots 关）。
不看：画布里的单元格（不是 DOM）、语音面板（desktop_probe 已在真实桌面窗口里测过）。

运行（dev server 已启动；不调模型、不出声）：
    .venv/bin/python3 audit-tools/probes/layout_matrix_probe.py
    .venv/bin/python3 audit-tools/probes/layout_matrix_probe.py --sizes 960,1280 --themes 浅色 --no-shots
输出：audit-tools/.work/out/layout_matrix/results.json + shots/*.png；标准输出是问题汇总。
退出码：有 offscreen / overlap / bar-overflow / key-hidden 就 1（truncated / small-target 只列不计，多半是已知的 9–10px 小字）。
"""
import argparse
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import WORK, dispose, launch_chrome  # noqa: E402
import visual_audit as va  # noqa: E402  复用 VA / SAMPLE / STUBS

# 尺寸按桌面版真实会出现的来：最小 960×600（tauri.conf.json 的 minWidth/minHeight）、默认 1280×800、
# 笔记本外接 1440×900、大屏 1920×1080。再窄一档 1100 看逼近最小值时的样子。
SIZES = [(960, 600), (1100, 700), (1280, 800), (1440, 900), (1920, 1080)]
THEMES = [("浅色", "light"), ("深色", "dark")]

# 界面状态：名字 → (打开的 JS, 确认打开的选择器, 关闭的 JS)。打开/关闭都用 desktop_probe 里验证过的入口。
STATES = [
    ("主界面", "true", ".univer-container", "true"),
    ("智能侧栏", "document.querySelector('button[aria-label=\"打开智能侧边栏\"]')?.click(); true", ".agent-sidebar",
     "document.querySelector('.agent-head-actions .agent-icon-btn[title=\"关闭\"]')?.click(); true"),
    ("设置", "document.querySelector('button[title=\"设置\"]')?.click(); true", ".settings-tab",
     "document.querySelector('.settings-close')?.click(); true"),
    ("工作簿结构", "document.querySelector('button[aria-label=\"打开工作簿结构\"]')?.click(); true", ".meta-panel",
     "document.querySelector('.meta-close')?.click(); true"),
    ("帮助中心", "document.querySelector('button[aria-label=\"打开帮助中心\"]')?.click(); true", ".help-modal",
     "document.querySelector('.help-modal .settings-close')?.click(); true"),
    ("图表弹窗", "[...document.querySelectorAll('button')].find(b => (b.title || '').startsWith('插入图表'))?.click(); true", ".chart-modal",
     "document.querySelector('.chart-modal')?.closest('.modal-mask')?.click(); true"),
    ("页面列表", "document.querySelector('button[aria-label=\"打开页面列表\"]')?.click(); true", ".page-list-overlay .page-list-modal",
     "document.querySelector('.page-list-overlay')?.click(); true"),
    ("技能中心", "document.querySelector('button[aria-label=\"打开技能中心\"]')?.click(); true", ".skill-overlay .skill-modal",
     "document.querySelector('.skill-overlay')?.click(); true"),
]

EXTRA = r"""
window.__lm = {
  bars() {
    const out = [];
    const r = (name, el) => { if (!el || el.getClientRects().length === 0) return;
      if (el.scrollWidth > el.clientWidth + 1) out.push({ kind: 'bar-overflow', bar: name, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth }); };
    r('titlebar', document.querySelector('.titlebar')); r('doc-tabs', document.querySelector('.doc-tabs'));
    r('actionbar', document.querySelector('.actionbar')); r('formatbar', document.querySelector('.formatbar'));
    r('formulabar', document.querySelector('.formulabar')); r('statusbar', document.querySelector('.statusbar'));
    return out;
  },
  keyHidden() {
    const shown = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight; };
    const out = [];
    const keys = { '新建标签': '.doc-tabs button, .titlebar button[aria-label*="新建"]', '设置': 'button[title="设置"]',
      '帮助': '.help-btn', '智能侧栏': 'button[aria-label="打开智能侧边栏"]', '表格': '.univer-container', '语音': 'button[aria-label="打开语音助手"]' };
    for (const [k, sel] of Object.entries(keys)) { const s = shown(sel); if (s === false) out.push({ kind: 'key-hidden', key: k, sel }); }
    return out;
  },
  // 图表弹窗专查（2026-11-30 发现：600 高时左栏滚动区只剩 149px，分类轴 / 数值系列的字段第一眼只看得到一半）。
  // 判据：左栏滚动区高度 ≥ 200px，且“分类轴”那一节的字段按钮至少一半在滚动区内可见（不用滚）。
  chartModal() {
    const body = document.querySelector('.chart-scroll-body'); if (!body) return [];
    const out = []; const bb = body.getBoundingClientRect();
    if (bb.height < 200) out.push({ kind: 'chart-left-cramped', scrollBodyHeight: Math.round(bb.height) });
    const sec = [...document.querySelectorAll('.chart-field-section')].find((s) => /分类轴/.test(s.textContent));
    const chips = sec ? [...sec.querySelectorAll('.chart-field-chip')] : [];
    const vis = chips.filter((c) => { const r = c.getBoundingClientRect(); return r.top >= bb.top - 1 && r.bottom <= bb.bottom + 1; }).length;
    if (chips.length && vis < Math.ceil(chips.length / 2)) out.push({ kind: 'chart-fields-hidden', visible: vis, total: chips.length, scrollBodyHeight: Math.round(bb.height) });
    return out;
  },
};
true;
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sizes", default=",".join(f"{w}x{h}" for w, h in SIZES))
    ap.add_argument("--themes", default=",".join(t[0] for t in THEMES))
    ap.add_argument("--states", default="")
    ap.add_argument("--no-shots", action="store_true")
    ap.add_argument("--out", default=str(WORK / "out" / "layout_matrix"))
    a = ap.parse_args()
    sizes = [tuple(int(x) for x in s.lower().split("x")) for s in a.sizes.split(",") if s]
    themes = [t for t in THEMES if t[0] in a.themes.split(",")]
    states = [s for s in STATES if not a.states or s[0] in a.states.split(",")]
    out = Path(a.out); (out / "shots").mkdir(parents=True, exist_ok=True)

    chrome, sess = launch_chrome("layout-matrix", window_size="1920,1080")
    results = {"issues": [], "cells": [], "errors": []}
    try:
        if not sess.open_app():
            print("页面未就绪：确认 dev server 在运行"); sys.exit(2)
        sess.ev(va.SAMPLE); sess.ev(va.STUBS); sess.ev(va.VA); sess.ev(EXTRA)

        def set_size(w, h):
            sess.send("Emulation.setDeviceMetricsOverride", {"width": w, "height": h, "deviceScaleFactor": 1, "mobile": False})
            time.sleep(0.9)

        def set_theme(label):
            sess.ev("[...document.querySelectorAll('.settings-tab')].find(b => b.textContent.trim() === '外观')?.click(); true")
            sess.ev(f"[...document.querySelectorAll('.theme-opt')].find(b => b.textContent.includes({json.dumps(label)}))?.click(); true")
            time.sleep(0.3)

        def ensure_settings(open_):
            is_open = bool(sess.ev("!!document.querySelector('.settings-tab')"))
            if open_ and not is_open:
                sess.ev("document.querySelector('button[title=\"设置\"]')?.click(); true"); time.sleep(0.5)
            elif not open_ and is_open:
                sess.ev("document.querySelector('.settings-close')?.click(); true"); time.sleep(0.5)

        for label, _ in themes:
            for (w, h) in sizes:
                set_size(w, h)
                ensure_settings(True); set_theme(label); ensure_settings(False)
                for name, open_js, sel, close_js in states:
                    try:
                        sess.ev(f"(() => {{ {open_js} }})()")
                        ok = False
                        for _ in range(25):
                            time.sleep(0.2)
                            if sess.ev(f"!!document.querySelector({json.dumps(sel)})"):
                                ok = True; break
                        time.sleep(0.6)
                        res = sess.ev(f"window.__va.audit({json.dumps(name)}, null)")
                        extra = sess.ev("[...window.__lm.bars(), ...window.__lm.keyHidden(), ...(window.__lm.chartModal ? window.__lm.chartModal() : [])]")
                        cell = {"theme": label, "w": w, "h": h, "state": name, "opened": ok, "layout": (res or {}).get("layout", []), "extra": extra or []}
                        results["cells"].append(cell)
                        for l in cell["layout"]:
                            results["issues"].append({"theme": label, "size": f"{w}x{h}", **l})
                        for e in cell["extra"]:
                            results["issues"].append({"theme": label, "size": f"{w}x{h}", "state": name, **e})
                        if not a.no_shots:
                            safe = f"{label}_{w}x{h}_{name}"
                            sess.shot(out / "shots" / ("".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in safe)[:60] + ".png"))
                        sess.ev(f"(() => {{ {close_js} }})()")
                        time.sleep(0.5)
                        left = sess.ev(f"!!document.querySelector({json.dumps(sel)})")
                        if left and name not in ("主界面",):
                            # 关不掉就按 Esc 再试一次；还关着就记下来，别让下一个状态被污染
                            sess.ev("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true"); time.sleep(0.4)
                    except Exception as e:
                        results["errors"].append({"theme": label, "size": f"{w}x{h}", "state": name, "error": str(e)[:300]})
                        try:
                            sess.ev("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true")
                        except Exception:
                            pass
    finally:
        dispose(sess)

    (out / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")
    hard = [i for i in results["issues"] if i.get("kind") in ("offscreen", "overlap", "bar-overflow", "key-hidden", "chart-left-cramped", "chart-fields-hidden")]
    soft = [i for i in results["issues"] if i.get("kind") in ("truncated", "small-target")]
    not_opened = [c for c in results["cells"] if not c["opened"]]
    print(f"布局矩阵：{len(results['cells'])} 个组合（{len(themes)} 主题 × {len(sizes)} 尺寸 × {len(states)} 状态）；截图 {'关' if a.no_shots else str(len(results['cells'])) + ' 张'}")
    print(f"  硬问题（出窗 / 重叠 / 工具栏溢出 / 关键按钮不见）：{len(hard)}")
    print(f"  软问题（文字截断 / 点击目标小）：{len(soft)}")
    print(f"  没打开的状态：{len(not_opened)}   执行错误：{len(results['errors'])}")
    by = {}
    for i in hard:
        k = (i.get("kind"), i.get("state") or i.get("bar") or i.get("key"), i.get("key") or i.get("bar") or "")
        by.setdefault(k, set()).add(f"{i.get('theme')}@{i.get('size')}")
    for (kind, state, key), wheres in sorted(by.items(), key=lambda kv: (kv[0][0], kv[0][1] or "")):
        print(f"   [{kind}] {state or ''} {key[:70]}  ← {len(wheres)} 个组合: {sorted(wheres)[:6]}{' …' if len(wheres) > 6 else ''}")
    for c in not_opened[:8]:
        print(f"   [not-opened] {c['theme']}@{c['w']}x{c['h']} {c['state']}")
    for e in results["errors"][:8]:
        print(f"   [error] {e}")
    print(f"结果：{out / 'results.json'}")
    sys.exit(1 if hard or not_opened or results["errors"] else 0)


if __name__ == "__main__":
    main()
