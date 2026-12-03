#!/usr/bin/env python3
"""daily_probe.py · 2026-11 日常小功能探针（撤销/重做按钮 · 导出 CSV · 底栏 Σ · 行高/列宽对话框）

前置：工作副本自己的 dev server 已在运行（本次验证用 http://localhost:5192/，见 SHEETPI_URL）。
用法：cd audit-tools/probes && SHEETPI_URL=http://localhost:5192/ <主仓库 .venv 的 python3> daily_probe.py
只跑部分探针：... daily_probe.py undo_redo export_csv
截图落在 audit-tools/evidence/screenshots/daily/（浅色/深色 × 主界面/尺寸对话框）。
说明：@probe 的 JS 体由 harness.js() 包成 async IIFE 并注入 PRELUDE（S/api/mk/load 等），体末必须 return。
"""
import base64
import time
from pathlib import Path

from harness import probe, run, PRELUDE, PROBES, URL  # noqa: F401

DAILY_SHOTS = Path(__file__).resolve().parent.parent / "evidence" / "screenshots" / "daily"
READY = "typeof window.__SHEETPI__==='object' && !!window.__SHEETPI__.api && typeof window.__SHEETPI__.runTask==='function'"

# 各探针 JS 体共用的断言小工具（PRELUDE 之后拼接；S/api/mk/load 来自 PRELUDE）
ASSERT = r"""
const __logs = [];
const A = (cond, msg) => { __logs.push((cond ? "ok: " : "FAIL: ") + msg); return cond; };
const D = window.__SHEETPI_DAILY__;
const btnUndo = () => document.querySelector(".daily-undo");
const btnRedo = () => document.querySelector(".daily-redo");
const dailyStatus = () => D?.undoRedoStatus?.() ?? null;
const isEmptyV = (v) => v === null || v === undefined || v === "";
const setNative = (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
};
"""


@probe("layout_buttons")
def _():
    return ASSERT + r'''
  const bar = document.querySelector(".formatbar");
  if (!A(!!bar, "工具栏 .formatbar 存在")) return { logs: __logs };
  const newBtns = [...document.querySelectorAll(".daily-undo,.daily-redo,.daily-size-btn,button[title='导出 CSV（当前工作表）']")];
  if (!A(newBtns.length === 4, "四个新增按钮都在工具栏里（撤销/重做/CSV/行高列宽），实际 " + newBtns.length)) return { logs: __logs };
  const after = { h: bar.offsetHeight, sw: bar.scrollWidth, cw: bar.clientWidth };
  const saved = newBtns.map((b) => b.style.display);
  newBtns.forEach((b) => { b.style.display = "none"; });
  const before = { h: bar.offsetHeight, sw: bar.scrollWidth, cw: bar.clientWidth };
  newBtns.forEach((b, i) => { b.style.display = saved[i]; });
  A(before.h === after.h, "工具栏高度不变（没换行没挤坏）：改动前 " + before.h + "px → 改动后 " + after.h + "px");
  A(after.h <= 44, "工具栏高度仍是单行（≤44px）：实际 " + after.h + "px");
  return { logs: __logs, before, after,
    btnWidths: newBtns.map((b) => Math.round(b.getBoundingClientRect().width)) };
'''


@probe("undo_redo")
def _():
    return ASSERT + r'''
  await sleep(600);
  // 新文档：撤销/重做都置灰
  const st0 = dailyStatus();
  A(btnUndo()?.disabled === true, "新文档「撤销」置灰");
  A(btnRedo()?.disabled === true, "新文档「重做」置灰");
  // 改一个单元格：撤销亮
  const sheet = api.getActiveWorkbook().getActiveSheet();
  sheet.getRange(0, 0).setValue(123);
  await sleep(600);
  const st1 = dailyStatus();
  A(btnUndo()?.disabled === false, "改单元格后「撤销」亮起：" + JSON.stringify(st1));
  // 点撤销按钮：值恢复、状态跟着变
  btnUndo().click();
  await sleep(600);
  const vAfterUndo = sheet.getRange(0, 0).getValue();
  const st2 = dailyStatus();
  A(isEmptyV(vAfterUndo), "点「撤销」后 A1 恢复空：" + JSON.stringify(vAfterUndo));
  A(st2.undos === 0, "撤销后 undos 归零：" + JSON.stringify(st2));
  A(btnRedo()?.disabled === false, "撤销后「重做」亮起");
  // 点重做按钮：值回来
  btnRedo().click();
  await sleep(600);
  const vAfterRedo = sheet.getRange(0, 0).getValue();
  A(vAfterRedo === 123, "点「重做」后 A1 恢复 123：" + JSON.stringify(vAfterRedo));
  // 与 ⌘Z 同一个撤销栈：再写一格，用 api.undo()（=⌘Z 的同一条命令路径）撤一步，
  // 然后点「重做」按钮能把 api.undo 弹出去的那步做回来 —— 两边共享同一栈
  sheet.getRange(1, 0).setValue(7);
  await sleep(500);
  await api.undo();
  await sleep(500);
  const vApiUndo = sheet.getRange(1, 0).getValue();
  A(isEmptyV(vApiUndo), "api.undo()（⌘Z 同路径）撤掉 B1");
  btnRedo().click();
  await sleep(500);
  const vRedoAfterApi = sheet.getRange(1, 0).getValue();
  A(vRedoAfterApi === 7, "「重做」按钮把 api.undo 的那步做回来（同一撤销栈）：" + JSON.stringify(vRedoAfterApi));
  // 切换文档后状态正确：新文档置灰
  await load({}, "doc2.xlsx");
  await sleep(400);
  const st5 = dailyStatus();
  A(btnUndo()?.disabled === true && btnRedo()?.disabled === true, "切到新文档后两个按钮都置灰：" + JSON.stringify(st5));
  // 切回第一个文档：撤销栈还在，「撤销」亮
  const docs = S.docs();
  await S.switchDoc(docs[0].key);
  await sleep(800);
  const st6 = dailyStatus();
  A(btnUndo()?.disabled === false, "切回原文档后「撤销」亮（栈随文档保留）：" + JSON.stringify(st6));
  return { logs: __logs,
    counts: { fresh: st0, afterEdit: st1, afterUndo: st2, secondDoc: st5, backToFirst: st6 } };
'''


@probe("export_csv")
def _():
    return ASSERT + r'''
  // 两张表：Sheet1（含百分比/日期格式 + 引号换行）+ 汇总（另一张表）
  await S.loadSnapshot(mk({
    0: { 0: { v: "品名" }, 1: { v: "折扣" }, 2: { v: "日期" } },
    1: { 0: { v: 'a,"b"' }, 1: { v: 0.125 }, 2: { v: 45657 } },
    2: { 0: { v: "line1\nline2" }, 1: { v: 0.5 }, 2: { v: 45658 } },
  }, "two.xlsx", { extraSheets: [{ id: "s2", name: "汇总" }] }), "two.xlsx", null);
  await sleep(1000);
  const sheet = api.getActiveWorkbook().getActiveSheet();
  A(String(sheet.getSheetName()) === "Sheet1", "当前表是 Sheet1：" + sheet.getSheetName());
  sheet.getRange(1, 1).setNumberFormat?.("0.00%");
  sheet.getRange(2, 1).setNumberFormat?.("0.00%");
  sheet.getRange(1, 2).setNumberFormat?.("yyyy-mm-dd");
  sheet.getRange(2, 2).setNumberFormat?.("yyyy-mm-dd");
  await sleep(400);
  const other = api.getActiveWorkbook().getSheetByName("汇总");
  other.getRange(0, 0).setValue("另一张表的哨兵值");
  await sleep(400);

  // 拦下下载：点「导出 CSV」按钮，抓 anchor 的文件名和内容
  const origClick = HTMLAnchorElement.prototype.click;
  let captured = null;
  HTMLAnchorElement.prototype.click = function () { captured = { name: this.download || "", href: this.href }; };
  const origPicker = window.showSaveFilePicker;
  window.showSaveFilePicker = undefined;      // headless 无用户手势，走下载兜底路径
  const origConfirm = window.confirm;
  window.confirm = () => true;
  const csvBtn = document.querySelector("button[title='导出 CSV（当前工作表）']");
  if (!A(!!csvBtn, "工具栏存在「导出 CSV」按钮")) { HTMLAnchorElement.prototype.click = origClick; return { logs: __logs }; }
  csvBtn.click();
  await sleep(1500);
  HTMLAnchorElement.prototype.click = origClick;
  window.confirm = origConfirm;
  window.showSaveFilePicker = origPicker;
  if (!A(!!captured, "点击后触发了下载")) return { logs: __logs };
  A(captured.name.endsWith(".csv"), "下载文件名以 .csv 结尾：" + captured.name);
  const raw = await (await fetch(captured.href)).arrayBuffer();
  const head = new Uint8Array(raw.slice(0, 3));
  A(head[0] === 0xEF && head[1] === 0xBB && head[2] === 0xBF, "导出内容带 UTF-8 BOM（EF BB BF）");
  const csvText = new TextDecoder("utf-8").decode(raw);
  A(csvText.includes("品名,折扣,日期"), "导出的是当前表内容（表头行）");
  A(csvText.includes("12.50%"), "百分比写显示值 12.50%：" + csvText.split("\n")[1]);
  A(csvText.includes("2024-12-31"), "日期写显示值 2024-12-31");
  A(csvText.includes('"a,""b"""') && csvText.includes('"line1'), "引号与换行正确转义");
  A(!csvText.includes("另一张表的哨兵值"), "另一张表的数据没有混进 CSV");
  // 导出后另一张表本身不受影响
  const v = other.getRange(0, 0).getValue();
  A(v === "另一张表的哨兵值", "导出后汇总表数据不受影响：" + JSON.stringify(v));
  const snapNow = await api.getActiveWorkbook().save();
  const sheetCount = Array.isArray(snapNow.sheets) ? snapNow.sheets.length : Object.keys(snapNow.sheets ?? {}).length;
  A(sheetCount === 2, "工作簿仍是两张表（没有丢表）：" + sheetCount);
  const toast = document.querySelector(".toast")?.textContent ?? "";
  A(toast.includes("当前表"), "多表工作簿有提示说明只导出当前表：" + toast);
  return { logs: __logs, fileName: captured.name };
'''


@probe("autosum")
def _():
    return ASSERT + r'''
  const select = (sheet, r, c, rows, cols) => { sheet.setActiveRange(sheet.getRange(r, c, rows, cols)); };
  // 单列多行 → 下方
  const sheet = await load({ 0: { 0: { v: 1 } }, 1: { 0: { v: 2 } }, 2: { 0: { v: 3 } }, 3: { 0: { v: 4 } } }, "sum1.xlsx");
  select(sheet, 0, 0, 4, 1);
  await sleep(1700);      // 底栏求和每 800ms 轮询一次
  const sumBtn = document.querySelector(".footer-sum-btn");
  if (!A(!!sumBtn, "选区有数值时底栏出现「求和」按钮")) return { logs: __logs };
  sumBtn.click();
  await sleep(800);
  const f1 = sheet.getRange(4, 0).getFormula();
  A(f1 === "=SUM(A1:A4)", "单列选区：A5 写入 =SUM(A1:A4)，实际 " + f1);
  await sleep(400);
  const d1 = sheet.getRange(4, 0).getDisplayValue();
  A(String(d1) === "10", "A5 算出正确的和 10，实际 " + d1);
  await api.undo();
  await sleep(600);
  const afterUndo = sheet.getRange(4, 0).getValue();
  const fAfterUndo = sheet.getRange(4, 0).getFormula();
  A(isEmptyV(afterUndo) && isEmptyV(fAfterUndo), "一次 undo 恢复（A5 清空）：" + JSON.stringify(afterUndo) + "/" + fAfterUndo);

  // 多行多列 → 每列下方各一个
  const sheet2 = await load({ 0: { 0: { v: 1 }, 1: { v: 5 } }, 1: { 0: { v: 2 }, 1: { v: 6 } } }, "sum2.xlsx");
  select(sheet2, 0, 0, 2, 2);
  await sleep(1700);
  document.querySelector(".footer-sum-btn")?.click();
  await sleep(800);
  const fA = sheet2.getRange(2, 0).getFormula();
  const fB = sheet2.getRange(2, 1).getFormula();
  A(fA === "=SUM(A1:A2)" && fB === "=SUM(B1:B2)", "多行多列：每列下方各一个，实际 " + fA + " / " + fB);

  // 目标格已有内容 → 不覆盖，换到右侧
  const sheet3 = await load({ 0: { 0: { v: 1 } }, 1: { 0: { v: 2 } }, 2: { 0: { v: 3 } }, 3: { 0: { v: 4 } }, 4: { 0: { v: "占用" } } }, "sum3.xlsx");
  select(sheet3, 0, 0, 4, 1);
  await sleep(1700);
  document.querySelector(".footer-sum-btn")?.click();
  await sleep(800);
  const occupied = sheet3.getRange(4, 0).getValue();
  A(occupied === "占用", "目标格有内容时不覆盖：A5 仍是 " + JSON.stringify(occupied));
  const fRight = sheet3.getRange(3, 1).getFormula();
  A(fRight === "=SUM(A1:A4)", "下方被占用换到右侧 B4 写入，实际 " + (fRight || "(无)"));
  return { logs: __logs };
'''


@probe("size_dialog")
def _():
    return ASSERT + r'''
  const sizeBtn = () => document.querySelector(".daily-size-btn");
  const dlg = () => document.querySelector(".daily-size-modal");
  const input = () => document.querySelector(".daily-size-input");
  const confirmBtn = () => dlg()?.querySelector(".formula-fix-foot .primary");
  const cancelBtn = () => dlg()?.querySelector(".formula-fix-foot button:not(.primary)");
  const openForRows = async (sheet) => {
    sheet.setActiveRange(sheet.getRange(0, 0, 3, sheet.getMaxColumns()));
    await sleep(300);
    sizeBtn().click();
    await sleep(400);
  };
  const sheet = await load({ 0: { 0: { v: "x" } } }, "size.xlsx");
  // 行高：选中 3 行设为 45
  await openForRows(sheet);
  if (!A(!!dlg(), "点「行高 / 列宽」弹出对话框")) return { logs: __logs };
  const tabOn = dlg()?.querySelector(".daily-size-tab.on")?.textContent;
  A(tabOn === "行高", "整行选中时默认行模式：" + tabOn);
  const h0 = Number(sheet.getRowHeight(0));
  A(Number(input()?.value) === Math.round(h0), "输入框预填当前行高 " + h0 + "，实际 " + input()?.value);
  setNative(input(), "45");
  await sleep(200);
  confirmBtn().click();
  await sleep(700);
  const hs = [0, 1, 2].map((r) => Number(sheet.getRowHeight(r)));
  A(hs.every((h) => h === 45), "三行行高都变成 45：" + hs.join(","));
  // 撤销恢复
  await api.undo();
  await sleep(600);
  const hsBack = [0, 1, 2].map((r) => Number(sheet.getRowHeight(r)));
  A(hsBack.every((h) => h === h0), "撤销后行高恢复 " + h0 + "：" + hsBack.join(","));
  // 取消不改
  await openForRows(sheet);
  setNative(input(), "100");
  await sleep(200);
  cancelBtn().click();
  await sleep(400);
  A(!dlg(), "取消后对话框关闭");
  const hsCancel = [0, 1, 2].map((r) => Number(sheet.getRowHeight(r)));
  A(hsCancel.every((h) => h === h0), "取消不改行高：" + hsCancel.join(","));
  // 列宽：选中 3 列设为 120
  sheet.setActiveRange(sheet.getRange(0, 0, sheet.getMaxRows(), 3));
  await sleep(300);
  sizeBtn().click();
  await sleep(400);
  const tabOn2 = dlg()?.querySelector(".daily-size-tab.on")?.textContent;
  A(tabOn2 === "列宽", "整列选中时自动切列模式：" + tabOn2);
  const w0 = Number(sheet.getColumnWidth(0));
  setNative(input(), "120");
  await sleep(200);
  confirmBtn().click();
  await sleep(700);
  const ws = [0, 1, 2].map((c) => Number(sheet.getColumnWidth(c)));
  A(ws.every((w) => w === 120), "三列列宽都变成 120：" + ws.join(","));
  await api.undo();
  await sleep(600);
  const wsBack = [0, 1, 2].map((c) => Number(sheet.getColumnWidth(c)));
  A(wsBack.every((w) => w === w0), "撤销后列宽恢复 " + w0 + "：" + wsBack.join(","));
  return { logs: __logs };
'''


CONTRAST_JS = r'''
  const rgb = (c) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const bgOf = (el) => { let e = el; while (e && e !== document.documentElement) {
    const m = getComputedStyle(e).backgroundColor.match(/rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s]+([\d.]+))?\)/);
    if (m && (m[4] === undefined || Number(m[4]) > 0.6)) return getComputedStyle(e).backgroundColor; e = e.parentElement; }
    return "rgb(255,255,255)"; };
  const ratio = (fg, bg) => { const l1 = lum(rgb(fg)), l2 = lum(rgb(bg)); const [a, b] = l1 > l2 ? [l1, l2] : [l2, l1]; return Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100; };
'''


def _themes(send, ev_):
    """浅色/深色主题各截两张图（主界面含工具栏与底栏、行高/列宽对话框），并测按钮文字对比度。"""
    out = {}
    DAILY_SHOTS.mkdir(parents=True, exist_ok=True)
    for theme in ("light", "dark"):
        ev_(f'localStorage.setItem("sheetpi.ui", JSON.stringify({{"theme":"{theme}"}})); true')
        send("Page.navigate", {"url": URL})
        deadline = time.time() + 60
        ready = False
        while time.time() < deadline:
            time.sleep(0.5)
            try:
                if ev_(READY):
                    ready = True
                    break
            except Exception:
                pass
        if not ready:
            out[theme] = {"PROBE_ERROR": "页面未就绪"}
            continue
        time.sleep(1.5)
        # 主界面：写几个数值、选中 2×2，让底栏「求和」出现、撤销亮起
        ev_("(async () => {\n" + PRELUDE + r'''
  const sheet = api.getActiveWorkbook().getActiveSheet();
  sheet.getRange(0, 0).setValue(1); sheet.getRange(0, 1).setValue(2);
  sheet.getRange(1, 0).setValue(3); sheet.getRange(1, 1).setValue(4);
  sheet.setActiveRange(sheet.getRange(0, 0, 2, 2));
  await sleep(2000);
})()''')
        # 工具栏 + 底栏按钮对比度（置灰状态除外，≤4.5 才记 FAIL）
        contrast = ev_("(function(){" + CONTRAST_JS + r'''
  const items = {};
  for (const sel of [".daily-undo", ".daily-redo", ".daily-size-btn", "button[title='导出 CSV（当前工作表）']", ".footer-sum-btn"]) {
    const el = document.querySelector(sel);
    if (!el) { items[sel] = null; continue; }
    items[sel] = { disabled: !!el.disabled, ratio: ratio(getComputedStyle(el).color, bgOf(el)) };
  }
  return items;
})()''')
        out[theme + "_toolbar"] = contrast
        png = send("Page.captureScreenshot", {"format": "png"})["data"]
        (DAILY_SHOTS / f"{theme}.png").write_bytes(base64.b64decode(png))
        # 打开行高/列宽对话框再截一张，并量对话框内按钮对比度
        ev_("(async () => {\n" + PRELUDE + r'''
  const sheet = api.getActiveWorkbook().getActiveSheet();
  sheet.setActiveRange(sheet.getRange(0, 0, 2, 2));
  await sleep(200);
  document.querySelector(".daily-size-btn")?.click();
  await sleep(500);
})()''')
        png = send("Page.captureScreenshot", {"format": "png"})["data"]
        (DAILY_SHOTS / f"{theme}-dialog.png").write_bytes(base64.b64decode(png))
        contrast2 = ev_("(function(){" + CONTRAST_JS + r'''
  const dlg = document.querySelector(".daily-size-modal");
  if (!dlg) return { PROBE_ERROR: "对话框未打开" };
  const items = {};
  const tab = dlg.querySelector(".daily-size-tab.on");
  if (tab) items["对话框·行高/列宽页签"] = { disabled: false, ratio: ratio(getComputedStyle(tab).color, bgOf(tab)) };
  const primary = dlg.querySelector(".formula-fix-foot .primary");
  if (primary) items["对话框·确定"] = { disabled: false, ratio: ratio(getComputedStyle(primary).color, bgOf(primary)) };
  const cancel = dlg.querySelector(".formula-fix-foot button:not(.primary)");
  if (cancel) items["对话框·取消"] = { disabled: false, ratio: ratio(getComputedStyle(cancel).color, bgOf(cancel)) };
  return items;
})()''')
        out[theme + "_dialog"] = contrast2
    # 对比度 ≥ 4.5:1（置灰除外）
    fails = []
    for k, v in out.items():
        if isinstance(v, dict):
            for sel, info in v.items():
                if isinstance(info, dict) and not info.get("disabled") and info.get("ratio", 99) < 4.5:
                    fails.append(f"FAIL: {k} {sel} 对比度 {info.get('ratio')} < 4.5")
    for f in fails:
        print(f)
    out["fails"] = fails
    out["shots"] = sorted(p.name for p in DAILY_SHOTS.glob("*.png"))
    return out


PROBES["themes"] = _themes


if __name__ == "__main__":
    run(PROBES)
