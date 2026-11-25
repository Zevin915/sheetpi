#!/usr/bin/env python3
"""拆分冒烟探针（refactor/app-split 第三轮：App.tsx 拆出 10 个弹窗/面板组件 + ui/Popover）。

静音 harness；针对 SHEETX_URL（本轮 http://localhost:5196/）。逐个打开被搬走的弹窗 /
面板 / 弹出层，确认最外层元素存在、类名与搬之前一致；并验证主界面三块（顶栏、格式栏、
表格区）的尺寸在开弹窗前后一致（弹窗都是 fixed 覆盖层，不应影响布局）：
  1. 主界面关键尺寸基线（.titlebar / .formatbar / #univer-container）；
  2. 汇总表弹窗 .modal.summary-modal（.modal-mask 包裹）；
  3. 字段菜单 .field-menu-head（summary 弹窗里点字段 chip，Popover 弹层，Esc 只关菜单）；
  4. 关闭汇总表弹窗（取消按钮，.modal-mask 消失）；
  5. 帮助中心 .modal.help-modal；
  6. 页面面板 .page-list-overlay + .page-list-modal.page-gallery-modal；
  7. 公式修正确认 .modal.formula-fix-modal（公式栏输入未加引号的 PIVOT 回车触发）；
  8. 关掉全部弹层后再量一次主界面关键尺寸，与基线一致。

运行：SHEETX_URL=http://localhost:5196/ python3 audit-tools/probes/split3_smoke.py
"""
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import dispose, js, launch_chrome  # noqa: E402

URL = os.environ.get("SHEETX_URL", "http://localhost:5196/")
OUT = Path(__file__).resolve().parent.parent / ".work" / "out" / "split3_smoke"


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


def key_dims_js():
    return r'''
const dim = (sel) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { w: Math.round(r.width), h: Math.round(r.height) };
};
return { topbar: dim(".titlebar"), formatbar: dim(".formatbar"), grid: dim("#univer-container") };
'''


def install_and_open(sess):
    sess.send("Page.enable")
    sess.send("Page.navigate", {"url": URL})
    ok = wait_ready(sess)
    return {"opened": True, "ready": ok}


def layout_baseline():
    return r'''
const dim = (sel) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { w: Math.round(r.width), h: Math.round(r.height) };
};
const dims = { topbar: dim(".titlebar"), formatbar: dim(".formatbar"), grid: dim("#univer-container") };
window.__SPLIT3_BASE__ = dims;
return dims;
'''


def summary_modal():
    return r'''
// 造一张小表并选中数据区（汇总表入口要求先有表头）
const rows = { 0: { 0: { v: "月份", t: 1 }, 1: { v: "销售额", t: 1 } } };
for (let i = 1; i <= 3; i++) rows[i] = { 0: { v: "M" + i, t: 1 }, 1: { v: 10 * i } };
await load(rows, "split3-summary.xlsx");
const sheet = api.getActiveWorkbook().getActiveSheet();
sheet.setActiveRange(sheet.getRange(0, 0, 4, 2));
await sleep(400);
const btn = [...document.querySelectorAll("button")].find((x) => (x.title || "").startsWith("汇总表：") && x.getBoundingClientRect().width > 0);
if (!btn) return { found: false };
btn.click();
await sleep(700);
const mask = document.querySelector(".modal-mask");
const modal = document.querySelector(".modal.summary-modal");
return {
  found: true,
  maskOpen: !!mask,
  modalOpen: !!modal && modal.getBoundingClientRect().height > 0,
  cls: modal ? modal.className : null,
  chips: document.querySelectorAll(".field-chip-btn").length,
};
'''


def field_menu():
    return r'''
const modal = document.querySelector(".modal.summary-modal");
if (!modal) return { summaryOpen: false };
const chip = modal.querySelector(".field-chip-btn");
if (!chip) return { summaryOpen: true, chipFound: false };
chip.click();
await sleep(500);
const head = document.querySelector(".popover .field-menu-head");
const headText = head ? head.textContent.trim() : null;
// 点菜单里的「行字段」：菜单自己的 onClick 会 setSumCfg + setFieldMenu(null)（不派发 Esc，
// 因为应用的「模态统一 Esc 关闭」会连汇总弹窗一起关掉——原应用就是这个行为）
const rowBtn = [...document.querySelectorAll(".popover .field-menu-btn")].find((b) => b.textContent.trim() === "行字段");
rowBtn?.click();
await sleep(400);
return {
  summaryOpen: true, chipFound: true,
  menuOpen: !!head,
  headText,
  menuClosed: !document.querySelector(".popover .field-menu-head"),
  summaryStillOpen: !!document.querySelector(".modal.summary-modal"),
  rowApplied: (modal.querySelector(".field-chip-btn")?.textContent ?? "").includes("行"),
};
'''


def summary_close():
    return r'''
const modal = document.querySelector(".modal.summary-modal");
if (!modal) return { summaryOpen: false };
const cancel = [...modal.querySelectorAll(".modal-actions button")].find((b) => b.textContent.trim() === "取消");
cancel?.click();
await sleep(400);
return { summaryOpen: true, maskClosed: !document.querySelector(".modal-mask") };
'''


def help_center():
    return r'''
const btn = [...document.querySelectorAll("button")].find((x) => (x.title || "") === "帮助中心" && x.getBoundingClientRect().width > 0);
if (!btn) return { found: false };
btn.click();
await sleep(600);
const modal = document.querySelector(".modal.help-modal");
const open = !!modal && modal.getBoundingClientRect().height > 0;
const cls = modal ? modal.className : null;
modal?.querySelector(".settings-close")?.click();
await sleep(400);
return { found: true, open, cls, closed: !document.querySelector(".modal.help-modal") };
'''


def pages_panel():
    return r'''
const btn = [...document.querySelectorAll("button")].find((x) => (x.title || "") === "页面（HTML 演示）" && x.getBoundingClientRect().width > 0);
if (!btn) return { found: false };
btn.click();
await sleep(600);
const overlay = document.querySelector(".page-list-overlay");
const modal = document.querySelector(".page-list-modal.page-gallery-modal");
const open = !!modal && modal.getBoundingClientRect().height > 0;
const closeBtn = [...(modal?.querySelectorAll("button") ?? [])].find((b) => b.textContent.trim() === "关闭");
closeBtn?.click();
await sleep(400);
return {
  found: true,
  open,
  cls: modal ? modal.className : null,
  overlayCls: overlay ? overlay.className : null,
  closed: !document.querySelector(".page-list-modal"),
};
'''


def formula_confirm():
    return r'''
const ta = document.querySelector(".fb-formula-input");
if (!ta) return { inputFound: false };
// 原文未加引号的 PIVOT：commit 时 normalizeFormulaWithIssues 会给出修正，弹出确认框
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
setter.call(ta, "=PIVOT(月份, 销售额, sum)");
ta.dispatchEvent(new Event("input", { bubbles: true }));
await sleep(300);
ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
await sleep(600);
const modal = document.querySelector(".modal.formula-fix-modal");
const open = !!modal && modal.getBoundingClientRect().height > 0;
const original = modal?.querySelector(".formula-fix-code.old")?.textContent ?? null;
const corrected = modal?.querySelector(".formula-fix-code.new")?.textContent ?? null;
const cancel = [...(modal?.querySelectorAll(".formula-fix-foot button") ?? [])].find((b) => b.textContent.trim() === "取消");
cancel?.click();
await sleep(400);
return {
  inputFound: true,
  open,
  cls: modal ? modal.className : null,
  original,
  corrected,
  closed: !document.querySelector(".modal.formula-fix-modal"),
};
'''


def layout_after():
    return r'''
const dim = (sel) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { w: Math.round(r.width), h: Math.round(r.height) };
};
const dims = { topbar: dim(".titlebar"), formatbar: dim(".formatbar"), grid: dim("#univer-container") };
const base = window.__SPLIT3_BASE__ ?? null;
const same = !!base && JSON.stringify(base) === JSON.stringify(dims);
return { dims, base, same };
'''


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    chrome, sess = launch_chrome(prefix="split3-smoke")
    results = {}
    steps = [
        ("install_and_open", lambda: install_and_open(sess)),
        ("layout_baseline", lambda: sess.ev(js(layout_baseline()))),
        ("summary_modal", lambda: sess.ev(js(summary_modal()))),
        ("field_menu", lambda: sess.ev(js(field_menu()))),
        ("summary_close", lambda: sess.ev(js(summary_close()))),
        ("help_center", lambda: sess.ev(js(help_center()))),
        ("pages_panel", lambda: sess.ev(js(pages_panel()))),
        ("formula_confirm", lambda: sess.ev(js(formula_confirm()))),
        ("layout_after", lambda: sess.ev(js(layout_after()))),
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
        "app_ready": results.get("install_and_open", {}).get("ready") is True,
        "summary_modal_opens": results.get("summary_modal", {}).get("maskOpen") is True
            and results.get("summary_modal", {}).get("modalOpen") is True
            and results.get("summary_modal", {}).get("cls") == "modal summary-modal"
            and (results.get("summary_modal", {}).get("chips") or 0) > 0,
        "field_menu_opens_and_closes_only_menu": results.get("field_menu", {}).get("menuOpen") is True
            and results.get("field_menu", {}).get("menuClosed") is True
            and results.get("field_menu", {}).get("summaryStillOpen") is True
            and results.get("field_menu", {}).get("rowApplied") is True,
        "summary_modal_closes": results.get("summary_close", {}).get("maskClosed") is True,
        "help_center_opens_closes": results.get("help_center", {}).get("open") is True
            and results.get("help_center", {}).get("cls") == "modal help-modal"
            and results.get("help_center", {}).get("closed") is True,
        "pages_panel_opens_closes": results.get("pages_panel", {}).get("open") is True
            and results.get("pages_panel", {}).get("cls") == "page-list-modal page-gallery-modal"
            and results.get("pages_panel", {}).get("overlayCls") == "page-list-overlay"
            and results.get("pages_panel", {}).get("closed") is True,
        "formula_confirm_opens_closes": results.get("formula_confirm", {}).get("open") is True
            and results.get("formula_confirm", {}).get("cls") == "modal formula-fix-modal"
            and results.get("formula_confirm", {}).get("closed") is True
            and results.get("formula_confirm", {}).get("corrected") is not None,
        "main_layout_dims_unchanged": results.get("layout_after", {}).get("same") is True,
    }
    ok = sum(1 for v in checks.values() if v)
    for k, v in checks.items():
        print(("ok: " if v else "FAIL: ") + k, flush=True)
    print(f"\n结果: {ok} ok, {len(checks) - ok} FAIL")
    if ok != len(checks):
        sys.exit(1)


if __name__ == "__main__":
    main()
