#!/usr/bin/env python3
"""正式构建（没有 window.__SHEETPI__ 调试钩子）上的图表图层跟随验证（2026-11-27）。

背景：图表 / 图片图层曾依赖 window.__SHEETPI__.api 读滚动和缩放，而调试钩子只在 dev 构建创建，
正式包（打包的桌面版、pnpm build 产物）里两个函数永远返回 null / 1，图钉在原地不动。
这个探针在真正的正式构建上用真实输入（键盘 / 滚轮 / 缩放控件）验证：建图 → 滚动图跟着走、缩放图按比例缩。

运行步骤（先构建 + 起静态服务，再跑探针；不要跑 pnpm build，不要动 dist/）：
    pnpm exec vite build --outDir audit-tools/.work/dist-prod-overlay --emptyOutDir
    python3 -m http.server 5197 --bind 127.0.0.1 --directory audit-tools/.work/dist-prod-overlay   # 后台，跑完关掉
    SHEETPI_URL=http://127.0.0.1:5197/ .venv/bin/python3 audit-tools/probes/prod_overlay_probe.py

和 dev 探针的区别：正式包没有调试钩子，数据全靠真实输入——点单元格、CDP Input.insertText / Enter 键入、
对画布发 mouseWheel、用右下角缩放控件（点百分比输入框 → 输 80 → 回车）。

结果里每个布尔值都是断言（true = 通过）；有 false 或 PROBE_ERROR 时退出码为 1。以 _ 开头的键是原始数据。
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import launch_chrome, dispose, failed_flags  # noqa: E402

URL = os.environ.get("SHEETPI_URL", "http://127.0.0.1:5197/")
READY = '!!document.querySelector(\'button[title^="插入图表"]\') && !!document.querySelector("#univer-container canvas") && !!document.querySelector(".fb-formula-input")'

DATA_ROWS = 7      # 数据行数（另加 1 行表头）
DATA_COLS = 4      # 列：月份 / 广告投入 / 销售额 / 利润


def near(a, b, tol=2.01):
    return a is not None and b is not None and abs(a - b) <= tol


def main():
    chrome, sess = launch_chrome(prefix="prod-overlay", window_size="1600,1000")
    out = {}
    try:
        ok = sess.open_app(url=URL, ready_expr=READY, require_hook=False, wait_ready_s=60)
        if not ok:
            print("页面未就绪：确认已经 vite build 并起了静态服务（默认 http://127.0.0.1:5197/）")
            sys.exit(2)

        ev = sess.ev
        send = sess.send

        def poll(expr, cond, timeout=10.0):
            deadline = time.time() + timeout
            last = None
            while time.time() < deadline:
                try:
                    last = ev(expr)
                except Exception:
                    last = None
                if cond(last):
                    return True, last
                time.sleep(0.2)
            return False, last

        def click(x, y, n=1):
            send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": "left", "buttons": 1, "clickCount": n})
            send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": "left", "buttons": 0, "clickCount": n})

        def enter():
            send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 13})
            send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 13})

        addr = lambda: ev("(function(){ return document.querySelector('.fb-addr') ? document.querySelector('.fb-addr').textContent : null })()")

        # ---- 0) 确认真的在测正式包：没有调试钩子 ----
        out["prod_build_noDebugHook"] = ev("typeof window.__SHEETPI__ === 'undefined'") is True

        # ---- 1) 真实输入键入一张 8 行 × 4 列的数据表（点单元格 → insertText → Enter，回车后选区自动下移）----
        canvas = ev(r"""(() => { const cs = [...document.querySelectorAll('#univer-container canvas')].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 100 && r.height > 100).sort((a, b) => b.width * b.height - a.width * a.height);
          const r = cs[0]; return { left: r.left, top: r.top, w: r.width, h: r.height }; })()""")

        def click_cell(col, row):
            x = canvas["left"] + 48 + 24 + col * 88     # 行头 ~48 + 列 A 中点附近
            y = canvas["top"] + 22 + 12 + row * 24      # 列头 ~22 + 行中点附近
            click(x, y)
            time.sleep(0.25)

        headers = ["月份", "广告投入", "销售额", "利润"]
        for c in range(DATA_COLS):
            click_cell(c, 0)
            time.sleep(0.15)
            for r in range(DATA_ROWS + 1):
                if r == 0:
                    send("Input.insertText", {"text": headers[c]})
                else:
                    send("Input.insertText", {"text": headers[c] + str(r) if c == 0 else str(10 + r * (c * 7 + 3))})
                time.sleep(0.15)
                enter()
                time.sleep(0.25)
            expect = f"{chr(ord('A') + c)}{DATA_ROWS + 2}"   # 回车移到最后一行下面
            got_ok, got = poll("(function(){ return document.querySelector('.fb-addr') ? document.querySelector('.fb-addr').textContent : null })()",
                               lambda t: t == expect, timeout=5)
            out[f"_addrAfterCol{c}"] = got
            if not got_ok:
                break
        out["typedData_addrFollows"] = bool(got_ok)

        # ---- 2) 点数据区里的一个单元格 → 工具栏“插入图表”→ 弹窗里“插入图表”----
        click_cell(1, 2)
        time.sleep(0.3)
        btn = ev(r"""(() => { const b = document.querySelector('button[title^="插入图表"]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()""")
        out["toolbarChartButton_found"] = btn is not None
        if btn:
            click(btn["x"], btn["y"])
            ok_modal, _ = poll("(function(){ return !!document.querySelector('.chart-modal') })()", lambda v: v is True, timeout=6)
            out["chartModal_opened"] = bool(ok_modal)
            insert = ev(r"""(() => { const b = [...document.querySelectorAll('.chart-modal button')].find((x) => x.textContent.trim() === '插入图表'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()""")
            out["chartModal_insertButton_found"] = insert is not None
            if insert:
                click(insert["x"], insert["y"])
                ok_chart, _ = poll("(function(){ return !!document.querySelector('.chart-box') })()", lambda v: v is True, timeout=6)
                out["chart_created"] = bool(ok_chart)

        if not out.get("chart_created"):
            out["PROBE_ERROR"] = "正式包里没能建成图表（数据输入或弹窗流程失败），后续断言跳过"
            return out

        # ---- 3) 滚动：对表格画布发真实滚轮，图框要跟着移动；滚回去回到原位（±2 像素）----
        base = ev(r"""(() => {
          const g = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; };
          const grid = document.querySelector('.grid-wrap').getBoundingClientRect();
          return { chart: g('.chart-box'), grid: { l: grid.left, t: grid.top } };
        })()""")
        c0 = base["chart"]
        out["_baseline"] = base
        out["baseline_zoomIs100"] = ev(r"""(function(){ const i = [...document.querySelectorAll('.univer-container footer input')]; return i.length ? i[i.length - 1].value === '100%' : false })()""") is True

        def wheel(dy, n=8):
            for _ in range(n):
                send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": canvas["left"] + canvas["w"] / 2, "y": canvas["top"] + canvas["h"] / 2, "deltaX": 0, "deltaY": dy})
                time.sleep(0.12)

        wheel(240)
        ok_down, t_down = poll("(function(){ const g = document.querySelector('.chart-box'); return g ? g.getBoundingClientRect().top : null })()",
                               lambda t: t is not None and t < c0["t"] - 50)
        moved = ev(r"""(() => { const r = document.querySelector('.chart-box').getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; })()""")
        out["_afterScrollDown"] = moved
        out["scroll_chartFollows_down"] = bool(ok_down)
        out["scroll_chartLeftStays"] = bool(ok_down and near(moved["l"], c0["l"]))

        wheel(-240)
        ok_back, _ = poll("(function(){ const g = document.querySelector('.chart-box'); return g ? g.getBoundingClientRect().top : null })()",
                          lambda t: t is not None and abs(t - c0["t"]) <= 2)
        back = ev(r"""(() => { const r = document.querySelector('.chart-box').getBoundingClientRect(); return { l: r.left, t: r.top }; })()""")
        out["scrollBack_within2px"] = bool(ok_down and ok_back and near(back["l"], c0["l"]) and near(back["t"], c0["t"]))

        # ---- 4) 缩放：右下角缩放控件 100% → 80%，宽高变 0.8 倍（±2 像素），左上角仍压在原锚点 ----
        zin = ev(r"""(() => { const i = [...document.querySelectorAll('.univer-container footer input')]; if (!i.length) return null; const r = i[i.length - 1].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()""")
        out["zoomControl_found"] = zin is not None

        def zoom_to(percent):
            click(zin["x"], zin["y"], n=3)          # 三连击全选百分比输入框
            time.sleep(0.4)
            send("Input.insertText", {"text": str(percent)})
            time.sleep(0.2)
            enter()

        zoom_to(80)
        ok_z, w_z = poll("(function(){ const g = document.querySelector('.chart-box'); return g ? g.getBoundingClientRect().width : null })()",
                         lambda w: w is not None and w < c0["w"] - 10)
        z = ev(r"""(() => { const r = document.querySelector('.chart-box').getBoundingClientRect(); const i = [...document.querySelectorAll('.univer-container footer input')]; return { l: r.left, t: r.top, w: r.width, h: r.height, shown: i.length ? i[i.length - 1].value : null }; })()""")
        out["_zoom80"] = z
        out["zoom80_controlShows80"] = bool(ok_z and z["shown"] == "80%")
        out["zoom80_widthIs8of10"] = bool(ok_z and near(z["w"], c0["w"] * 0.8))
        out["zoom80_heightIs8of10"] = bool(ok_z and near(z["h"], c0["h"] * 0.8))
        out["zoom80_topLeftOnAnchor"] = bool(ok_z and near(z["l"] - base["grid"]["l"], (c0["l"] - base["grid"]["l"]) * 0.8)
                                             and near(z["t"] - base["grid"]["t"], (c0["t"] - base["grid"]["t"]) * 0.8))

        zoom_to(100)
        ok_r, _ = poll("(function(){ const g = document.querySelector('.chart-box'); return g ? g.getBoundingClientRect().width : null })()",
                       lambda w: w is not None and abs(w - c0["w"]) <= 2)
        out["zoomBack_sizeRestored"] = bool(ok_z and ok_r)
        return out
    finally:
        dispose(sess)
        import json
        print(json.dumps(out, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    result = main()
    bad, total = failed_flags({"prod_overlay": result})
    print(f"\n===== {total} 项断言通过，{len(bad)} 项失败 =====")
    for b in bad:
        print("  ✗", b)
    sys.exit(1 if bad else 0)
