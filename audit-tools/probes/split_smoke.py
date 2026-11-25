#!/usr/bin/env python3
"""拆分冒烟探针（refactor/app-split 第一轮：App.tsx 拆出 ui/、uiPrefs、appHelpers）。

静音 harness；针对 SHEETX_URL（本轮 http://localhost:5196/）。确认搬走的辅助代码在页面上都还在工作：
  1. 工具栏 / 格式栏按钮里的 SVG 图标都渲染出来了（抽查若干个，不是空的）；
  2. 设置里改图标大小后按钮尺寸跟着变（界面偏好）；
  3. 选中多个数值单元格，底栏出现求和胶囊（FooterSum）；
  4. 打开「最近打开」弹出层，结构正常（Popover）；
  5. 帮助中心里带示意图的条目能显示（HelpVisual）；
  6. window.__SHEETX__ 钩子在，runTask('chart-create', …) 能建图；
  7. 控制台没有新增报错（sessionStorage 累计 console.error / uncaught，跨刷新保留）。

运行：SHEETX_URL=http://localhost:5196/ python3 audit-tools/probes/split_smoke.py
"""
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import dispose, js, launch_chrome  # noqa: E402

URL = os.environ.get("SHEETX_URL", "http://localhost:5196/")
OUT = Path(__file__).resolve().parent.parent / ".work" / "out" / "split_smoke"

# 每个新 document 都装上报错采集（sessionStorage 累计，跨刷新保留）
ERR_CAPTURE = r"""
(() => {
  const KEY = '__SX_SMOKE_ERRORS__';
  const push = (m) => { try {
    const a = JSON.parse(sessionStorage.getItem(KEY) || '[]');
    a.push(String(m).slice(0, 200));
    sessionStorage.setItem(KEY, JSON.stringify(a.slice(-50)));
  } catch (e) {} };
  window.addEventListener('error', (e) => {
    push('uncaught: ' + (e.message || e.type));
    try {
      const st = (e.error && e.error.stack) ? String(e.error.stack) : '';
      if (st) {
        const a = JSON.parse(sessionStorage.getItem('__SX_SMOKE_STACKS__') || '[]');
        a.push(st.slice(0, 600));
        sessionStorage.setItem('__SX_SMOKE_STACKS__', JSON.stringify(a.slice(-10)));
      }
    } catch (x) {}
  });
  window.addEventListener('unhandledrejection', (e) => push('rejection: ' + String(e.reason).slice(0, 160)));
  const oe = console.error;
  console.error = function (...a) { push('console.error: ' + a.map((x) => String(x)).join(' ')); oe.apply(console, a); };
})();
"""


def wait_ready(sess, timeout_s=30):
    expr = "typeof window.__SHEETX__==='object' && !!window.__SHEETX__.api && typeof window.__SHEETX__.runTask==='function'"
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            if sess.ev(expr):
                time.sleep(1.5)
                return True
        except Exception:
            pass
        time.sleep(0.5)
    return False


def install_and_reload(sess):
    sess.send("Page.enable")
    sess.send("Page.addScriptToEvaluateOnNewDocument", {"source": ERR_CAPTURE})
    sess.send("Page.navigate", {"url": URL})
    ok = wait_ready(sess)
    return {"reloaded": True, "ready": ok}


def icons():
    return r'''
const snap = () => {
  // 注意：要分别查 .icon-btn / .fb-btn 下的 .icon-svg；拼字符串会变成 ".icon-btn, .fb-btn .icon-svg"
  const conts = [...document.querySelectorAll(".icon-btn .icon-svg"), ...document.querySelectorAll(".fb-btn .icon-svg")];
  const withSvg = conts.filter((c) => c.querySelector("svg"));
  const emptyOnes = conts.filter((c) => !c.querySelector("svg"))
    .map((c) => { const b = c.closest("button"); return (b && (b.title || b.className)) || "?"; });
  return { conts, withSvg, emptyOnes };
};
// 图标随界面逐步渲染，等稳定（最多 5 秒），再抽查
let s = snap();
for (let i = 0; i < 10 && s.emptyOnes.length > 0; i++) { await sleep(500); s = snap(); }
const btns = [...document.querySelectorAll(".icon-btn"), ...document.querySelectorAll(".fb-btn")];
const spots = {};
for (const t of ["新建（⌘N）", "打开 xlsx / csv（⌘O）", "保存（⌘S）", "另存为", "最近打开", "自动换行", "合并 / 拆分（已合并时点击可拆分）", "边框：有边框时点击清除，无边框时添加"]) {
  const b = btns.find((x) => (x.title || "") === t && x.getBoundingClientRect().width > 0);
  spots[t] = b ? !!b.querySelector(".icon-svg svg") : null;
}
const missing = Object.entries(spots).filter(([, v]) => v !== true).map(([k]) => k);
return {
  iconContainers: s.conts.length,
  withSvg: s.withSvg.length,
  empty: s.conts.length - s.withSvg.length,
  emptyTitles: s.emptyOnes,
  spotAllOk: missing.length === 0,
  missing,
};
'''


def footer_sum():
    return r'''
await load({ 0: { 0: { v: 1 } }, 1: { 0: { v: 2 } }, 2: { 0: { v: 3 } } }, "smoke-sum.xlsx");
const sheet = api.getActiveWorkbook().getActiveSheet();
sheet.setActiveRange(sheet.getRange(0, 0, 3, 1));
await sleep(1800);           // 底栏求和每 800ms 轮询一次
const pill = document.querySelector(".footer-sum");
const txt = pill ? pill.textContent.trim() : "";
return { pillVisible: !!pill && pill.getBoundingClientRect().width > 0, text: txt, hasSum6: txt.includes("6") };
'''


def popover_recents():
    return r'''
const btn = [...document.querySelectorAll("button")].find((x) => (x.title || "") === "最近打开");
if (!btn) return { found: false };
btn.click();
await sleep(500);
const pop = document.querySelector(".popover");
const r = pop ? pop.getBoundingClientRect() : null;
const title = pop?.querySelector(".popover-title")?.textContent?.trim() ?? "";
const emptyHint = !!pop?.querySelector(".recents-empty");
const open = !!pop && !!r && r.width > 0 && r.height > 0 && title === "最近打开";
// Escape 派发到 body 并冒泡：直接派发到 window 会命中 Univer ShortcutService 的
// checkElementInCurrentContainers（其内部 contains 需要 Node 目标），产生探针自身的报错
document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
await sleep(400);
return { found: true, open, title, emptyHint, size: r ? { w: Math.round(r.width), h: Math.round(r.height) } : null, closed: !document.querySelector(".popover") };
'''


def help_visual():
    return r'''
const btn = [...document.querySelectorAll("button")].find((x) => (x.title || "") === "帮助中心" && x.getBoundingClientRect().width > 0);
if (!btn) return { found: false };
btn.click();
await sleep(600);
const modal = document.querySelector(".help-modal");
if (!modal) return { found: true, modalOpen: false };
const nav = [...document.querySelectorAll(".help-nav-item")].find((b) => b.textContent.includes("汇总表"));
if (!nav) return { found: true, modalOpen: true, navFound: false };
nav.click();
await sleep(500);
const vis = document.querySelector(".help-visual.hv-table");
return {
  found: true, modalOpen: true, navFound: true,
  visualShown: !!vis && vis.getBoundingClientRect().height > 0,
  caption: vis ? (vis.querySelector(".hv-caption")?.textContent ?? "") : null,
};
'''


def chart_create():
    return r'''
const rows = { 0: { 0: { v: "月份", t: 1 }, 1: { v: "销售额", t: 1 } } };
for (let i = 1; i <= 3; i++) rows[i] = { 0: { v: "M" + i, t: 1 }, 1: { v: 10 * i } };
await load(rows, "smoke-chart.xlsx");
const hook = typeof S.runTask === "function";
await S.runTask("chart-create", { range: "A1:B4", kind: "bar" });
await sleep(900);
const snap = await S.getSnapshot();
const created = (snap.__charts ?? []).filter((c) => c.source === "created");
const m = created[created.length - 1];
return {
  hook, createdCount: created.length,
  kind: m ? m.kind : null,
  seriesNames: m ? (m.series ?? []).map((s) => s.name) : [],
};
'''


def ui_prefs_set():
    return r'''
document.querySelector(".settings-gear")?.click();
await sleep(400);
const tab = [...document.querySelectorAll(".settings-tab")].find((b) => b.textContent?.trim() === "外观");
if (!tab) return { tabFound: false };
tab.click();
await sleep(400);
const row = [...document.querySelectorAll(".pref-row")].find((r2) => r2.querySelector(".pref-label")?.textContent?.trim() === "图标大小");
if (!row) return { tabFound: true, rowFound: false };
const varBefore = getComputedStyle(document.documentElement).getPropertyValue("--btn-size").trim();
const btnBefore = document.querySelector(".icon-btn")?.offsetHeight ?? null;
const big = [...row.querySelectorAll(".seg-btn")].find((b) => b.textContent?.trim() === "大");
if (!big) return { tabFound: true, rowFound: true, bigBtn: false };
big.click();
await sleep(400);
const varAfter = getComputedStyle(document.documentElement).getPropertyValue("--btn-size").trim();
const btnAfter = document.querySelector(".icon-btn")?.offsetHeight ?? null;
let ls = null;
try { ls = JSON.parse(localStorage.getItem("sheetx.ui") || "null")?.iconSize ?? null; } catch {}
return {
  tabFound: true, rowFound: true, bigBtn: true,
  varBefore, varAfter, btnBefore, btnAfter, lsIconSize: ls,
  changed: varBefore !== varAfter && varAfter === "34px",
  saved: ls === "large",
};
'''


def ui_prefs_persist():
    return r'''
const v = getComputedStyle(document.documentElement).getPropertyValue("--btn-size").trim();
const icon = getComputedStyle(document.documentElement).getPropertyValue("--icon-size").trim();
const btnH = document.querySelector(".icon-btn")?.offsetHeight ?? null;
let ls = null;
try { ls = JSON.parse(localStorage.getItem("sheetx.ui") || "null")?.iconSize ?? null; } catch {}
return { varBtn: v, varIcon: icon, btnHeight: btnH, lsIconSize: ls, kept: v === "34px" && ls === "large" };
'''


def console_errors():
    return r'''
let errs = [], stacks = [];
try { errs = JSON.parse(sessionStorage.getItem("__SX_SMOKE_ERRORS__") || "[]"); } catch {}
try { stacks = JSON.parse(sessionStorage.getItem("__SX_SMOKE_STACKS__") || "[]"); } catch {}
// stroke-width 的 React DOM 属性警告来自 ICONS.chartCollection 的原始写法（逐字搬运，基线同样存在）
const known = (m) => m.includes("stroke-width");
const fresh = errs.filter((m) => !known(m));
return { count: errs.length, errors: errs.slice(0, 10), stacks: stacks.slice(0, 5), freshCount: fresh.length, freshErrors: fresh.slice(0, 10), clean: fresh.length === 0 };
'''


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    chrome, sess = launch_chrome(prefix="split-smoke")
    results = {}
    steps = [
        ("install_and_reload", lambda: install_and_reload(sess)),
        ("icons", lambda: sess.ev(js(icons()))),
        ("footer_sum", lambda: sess.ev(js(footer_sum()))),
        ("popover_recents", lambda: sess.ev(js(popover_recents()))),
        ("help_visual", lambda: sess.ev(js(help_visual()))),
        ("chart_create", lambda: sess.ev(js(chart_create()))),
        ("ui_prefs_set", lambda: sess.ev(js(ui_prefs_set()))),
        ("reload", lambda: reload_page(sess)),
        ("ui_prefs_persist", lambda: sess.ev(js(ui_prefs_persist()))),
        ("console_errors", lambda: sess.ev(js(console_errors()))),
    ]
    try:
        for name, fn in steps:
            t0 = time.time()
            try:
                out = fn()
                results[name] = out
                print(f"### {name} ({time.time() - t0:.1f}s)\n{json.dumps(out, ensure_ascii=False)}\n", flush=True)
            except Exception as e:
                results[name] = {"PROBE_ERROR": str(e)[:500]}
                print(f"### {name} PROBE_ERROR: {str(e)[:500]}\n", flush=True)
    finally:
        dispose(sess)
        (OUT / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1))
        print(f"结果已保存：{OUT / 'results.json'}")

    checks = {
        "icons_svg_render": results.get("icons", {}).get("empty") == 0 and results.get("icons", {}).get("spotAllOk") is True,
        "footer_sum_pill": results.get("footer_sum", {}).get("pillVisible") is True and results.get("footer_sum", {}).get("hasSum6") is True,
        "popover_opens_and_closes": results.get("popover_recents", {}).get("open") is True and results.get("popover_recents", {}).get("closed") is True,
        "help_visual_shows": results.get("help_visual", {}).get("visualShown") is True,
        "chart_create_works": results.get("chart_create", {}).get("hook") is True and results.get("chart_create", {}).get("createdCount", 0) >= 1,
        "ui_prefs_size_applies": results.get("ui_prefs_set", {}).get("changed") is True and results.get("ui_prefs_set", {}).get("saved") is True,
        "ui_prefs_kept_after_reload": results.get("ui_prefs_persist", {}).get("kept") is True,
        "console_clean": results.get("console_errors", {}).get("clean") is True,
    }
    ok = sum(1 for v in checks.values() if v)
    for k, v in checks.items():
        print(("ok: " if v else "FAIL: ") + k, flush=True)
    print(f"\n结果: {ok} ok, {len(checks) - ok} FAIL")
    if ok != len(checks):
        sys.exit(1)


def reload_page(sess):
    sess.send("Page.reload")
    ok = wait_ready(sess)
    return {"reloaded": True, "ready": ok}


if __name__ == "__main__":
    main()
