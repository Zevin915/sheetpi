#!/usr/bin/env python3
"""「用 SheetPi 打开」：系统交来的文件（2026-11-27，用户在访达的「打开方式」里找不到 SheetPi）。

背景：应用没有向系统声明能打开 xlsx / csv，所以「打开方式」里不列它、「其他…」里是灰的。补上声明（tauri.conf.json 的
bundle.fileAssociations）之后，系统交来的文件走这条路：Rust 把路径排队（macOS 是 RunEvent::Opened 里的文件 URL，
Windows / Linux 是启动参数），并发 sheetpi://open-requested 通知前端；前端在启动恢复完成后取一次（冷启动时事件发得早，
它还没在听），之后每收到通知再取一次。

做法：Chromium 里没有桌面壳，用 CDP 往页面里预先注入一个 __TAURI_INTERNALS__ 桩并刷新，模拟桌面壳。桩只实现这条路上用到的
几个调用：事件监听的登记、sheetpi_take_open_paths（返回探针排进去的路径）、plugin:fs 的 stat / read_file（返回探针给的文件内容）。
依次验证：上次会话的标签先恢复、冷启动时队列里的文件再打开；运行中收到通知也能打开；文件打不开时给出提示；
每条路径只打开一次。

真机上“访达 → 打开方式 → SheetPi”这一段（系统把文件交给应用、Rust 收到事件）只能人工试。

运行（dev server 在 5188）：
    SHEETPI_URL=http://localhost:5188/ .venv/bin/python3 audit-tools/probes/open_with_probe.py
结果里每个布尔值都是断言（true = 通过）；有 false 时退出码为 1。以 _ 开头的键是原始数据。
"""
import base64
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import PROJ, failed_flags, launch_chrome, dispose  # noqa: E402

FAKE_DIR = "/tmp/sheetpi-openwith"      # 桩里的路径，不用真的存在
COLD = FAKE_DIR + "/冷启动 打开方式测试.xlsx"     # 带空格和中文：真机上路径要经过 URL 编解码
WARM = FAKE_DIR + "/运行中-打开方式测试.csv"
MISSING = FAKE_DIR + "/不存在.xlsx"
COLD_SHEET = "数据"    # public/test-assets/aggregate.xlsx 的第一张表
WARM_A1 = "名称"       # 现写的 csv 的第一格


def stub_source(files: dict, queue: list) -> str:
    """files: {路径: (base64 内容, 修改时间毫秒)}；queue: 冷启动时已经在队列里的路径"""
    return (
        "(function () {\n"
        "  let nextId = 1; const callbacks = {};\n"
        "  const P = window.__probe = { listeners: {}, taken: [], invokes: {}, queue: " + json.dumps(queue, ensure_ascii=False) + ",\n"
        "    files: " + json.dumps(files, ensure_ascii=False) + " };\n"
        "  const fail = (msg) => Promise.reject(new Error('probe stub: ' + msg));\n"
        "  window.__TAURI_INTERNALS__ = {\n"
        "    transformCallback: function (cb) { const id = nextId++; callbacks[id] = cb; return id; },\n"
        "    unregisterCallback: function (id) { delete callbacks[id]; },\n"
        "    convertFileSrc: function (p) { return p; },\n"
        "    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },\n"
        "    invoke: function (cmd, args) {\n"
        "      P.invokes[cmd] = (P.invokes[cmd] || 0) + 1;\n"
        "      if (cmd === 'plugin:event|listen') { P.listeners[args.event] = args.handler; return Promise.resolve(nextId++); }\n"
        "      if (cmd === 'plugin:event|unlisten') { delete P.listeners[args.event]; return Promise.resolve(null); }\n"
        "      if (cmd === 'sheetpi_take_open_paths') { const q = P.queue; P.queue = []; P.taken.push(q); return Promise.resolve(q); }\n"
        "      if (cmd === 'plugin:fs|stat') {\n"
        "        const f = P.files[args.path];\n"
        "        return f ? Promise.resolve({ isFile: true, isDirectory: false, isSymlink: false, size: f.size, mtime: f.mtime, atime: null, birthtime: null })\n"
        "                  : fail('no such file: ' + args.path);\n"
        "      }\n"
        "      if (cmd === 'plugin:fs|read_file') {\n"
        "        const f = P.files[args.path];\n"
        "        return f ? Promise.resolve(Array.from(Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)))) : fail('no such file: ' + args.path);\n"
        "      }\n"
        "      return fail('no tauri (' + cmd + ')');\n"
        "    },\n"
        "  };\n"
        "  // 像 Rust 那样把事件交给前端登记的回调\n"
        "  P.fire = function (name) { const h = P.listeners[name]; if (typeof h !== 'number') return false;\n"
        "    callbacks[h]({ event: name, id: 1, payload: null }); return true; };\n"
        "})();"
    )


def reload_until(send, ev, ready, timeout=40.0):
    """刷新页面并等到就绪。刷新会让正在执行的脚本上下文消失，所以先容忍几次读失败。"""
    try:
        ev("window.__PROBE_OLD__ = true; true")
    except Exception:  # noqa: BLE001
        pass
    send("Page.reload", {"ignoreCache": False})
    deadline = time.time() + timeout
    while time.time() < deadline:
        time.sleep(0.5)
        try:
            if ev("window.__PROBE_OLD__ === undefined && (" + ready + ")"):
                time.sleep(1.0)
                return True
        except Exception:  # noqa: BLE001
            continue
    return False


def wait_for(ev, expr, timeout=20.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if ev(expr):
            return True
        time.sleep(0.4)
    return False


READY = "typeof window.__SHEETPI__ === 'object' && !!window.__SHEETPI__.api"

# 当前的标签、活动文档、最近打开（读界面和调试钩子）
STATE = r"""
(async () => {
  const S = window.__SHEETPI__;
  const names = S.docs().map((d) => d.name);
  const wb = S.api.getActiveWorkbook();
  const sh = wb && wb.getActiveSheet();
  const sheet = sh ? sh.getSheetName() : null;
  let a1 = null;
  try { a1 = sh ? sh.getRange('A1').getDisplayValue() : null; } catch (e) { a1 = 'ERR ' + e.message; }
  const recents = (await S.listRecents()).map((r) => r.name);
  return { names, title: document.title, sheet, a1, recents, tabs: document.querySelectorAll('.doc-tab').length,
           toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent) };
})()
"""


def main():
    files = {
        COLD: {"b64": base64.b64encode((PROJ / "public/test-assets/aggregate.xlsx").read_bytes()).decode(), "size": 4920, "mtime": 1764200000000},
        WARM: {"b64": base64.b64encode((WARM_A1 + ",数量\n甲,3\n乙,5\n").encode("utf-8")).decode(), "size": -1, "mtime": 1764200001000},
    }
    for f in files.values():
        if f["size"] < 0:
            f["size"] = len(base64.b64decode(f["b64"]))
    cold_name, warm_name = COLD.rsplit("/", 1)[1], WARM.rsplit("/", 1)[1]
    kept = "会话里原有的文件.xlsx"

    chrome, sess = launch_chrome(prefix="open-with-", window_size="1280,760")
    send, ev = sess.send, sess.ev
    out = {}
    try:
        if not sess.open_app():
            print("页面未就绪：确认 dev server 在运行")
            sys.exit(2)
        send("Page.enable")

        # ---------- 1) 网页模式：没有桌面壳，不会去取系统交来的文件 ----------
        s0 = ev(STATE)
        ev("(async () => { const S = window.__SHEETPI__; await S.loadSnapshot(await S.getSnapshot(), " + json.dumps(kept) + ", null); return true; })()")
        a = ev(STATE)
        base = s0["names"]      # 新开页面时的标签（空白「工作簿1」）：之后一直在，后面的标签数都按它来数
        out["web_mode_has_no_shell"] = ev("typeof window.__TAURI_INTERNALS__ === 'undefined'") is True
        out["web_mode_keeps_its_tabs"] = a["names"] == base + [kept] and a["tabs"] == len(base) + 1
        out["_web"] = a
        time.sleep(2)   # 会话恢复点落盘（1.2 秒防抖）

        # ---------- 2) 模拟桌面壳，冷启动时队列里已经有一个文件：先恢复上次的标签，再打开它 ----------
        ident = send("Page.addScriptToEvaluateOnNewDocument", {"source": stub_source(files, [COLD])})["identifier"]
        try:
            out["desktop_page_ready"] = reload_until(send, ev, READY)
            out["listener_registered"] = wait_for(ev, "typeof (window.__probe && window.__probe.listeners['sheetpi://open-requested']) === 'number'")
            out["cold_file_opened"] = wait_for(ev, "window.__SHEETPI__.docs().some((d) => d.name === " + json.dumps(cold_name) + ")")
            time.sleep(0.8)
            b = ev(STATE + ".then((s) => ({ ...s, probe: window.__probe }))")
            out["session_restored_before_cold_open"] = b["names"] == base + [kept, cold_name]
            out["cold_file_is_active"] = b["title"].endswith(cold_name + " · 简表 SheetPi")
            out["cold_file_content_read"] = b["sheet"] == COLD_SHEET
            out["cold_file_in_recents"] = cold_name in b["recents"]
            handed = [p for q in b["probe"]["taken"] for p in q]
            out["cold_path_handed_out_once"] = handed.count(COLD) == 1
            out["_cold"] = {"names": b["names"], "title": b["title"], "sheet": b["sheet"], "a1": b["a1"], "taken": b["probe"]["taken"],
                            "invokes": b["probe"]["invokes"]}

            # ---------- 3) 应用已经在运行：队列里又来了一个文件，Rust 发通知 ----------
            ev("window.__probe.queue = [" + json.dumps(WARM) + "]; window.__probe.fire('sheetpi://open-requested'); true")
            out["warm_file_opened"] = wait_for(ev, "window.__SHEETPI__.docs().some((d) => d.name === " + json.dumps(warm_name) + ")")
            time.sleep(0.8)
            c = ev(STATE + ".then((s) => ({ ...s, probe: window.__probe }))")
            out["warm_file_is_active"] = c["title"].endswith(warm_name + " · 简表 SheetPi")
            out["warm_file_content_read"] = c["a1"] == WARM_A1
            out["earlier_tabs_still_there"] = c["names"] == base + [kept, cold_name, warm_name] and c["tabs"] == len(base) + 3
            out["warm_path_handed_out_once"] = [p for q in c["probe"]["taken"] for p in q].count(WARM) == 1

            # ---------- 4) 文件打不开：给出提示，不新增标签，也不反复重试 ----------
            ev("window.__probe.queue = [" + json.dumps(MISSING) + "]; window.__probe.fire('sheetpi://open-requested'); true")
            out["missing_file_toast"] = wait_for(ev, "[...document.querySelectorAll('.toast')].some((t) => t.textContent.includes('打开失败'))")
            time.sleep(1.0)
            d = ev(STATE + ".then((s) => ({ ...s, probe: window.__probe }))")
            out["missing_file_no_tab"] = d["names"] == c["names"] and d["tabs"] == c["tabs"]
            all_paths = [p for q in d["probe"]["taken"] for p in q]
            out["each_path_handled_exactly_once"] = sorted(all_paths) == sorted([COLD, WARM, MISSING])
            out["no_duplicate_tabs"] = len([n for n in d["names"] if n == cold_name]) == 1 and len([n for n in d["names"] if n == warm_name]) == 1
            out["_final"] = {"names": d["names"], "title": d["title"], "toasts": d["toasts"], "taken": d["probe"]["taken"],
                             "invokes": d["probe"]["invokes"]}
        finally:
            send("Page.removeScriptToEvaluateOnNewDocument", {"identifier": ident})
            reload_until(send, ev, READY)
    finally:
        dispose(sess)
    return out


if __name__ == "__main__":
    results = {"open_with": main()}
    for name, res in results.items():
        print(f"### {name}")
        print(json.dumps(res, ensure_ascii=False, indent=1))
    bad, total = failed_flags(results)
    print(f"\n===== {total} 项断言通过，{len(bad)} 项失败 =====")
    for b in bad:
        print("  ✗", b)
    sys.exit(1 if bad else 0)
