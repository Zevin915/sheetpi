#!/usr/bin/env python3
"""助手本地 API 的端到端（真实桌面 app + mock 模型）：

    起 vite dev（隔离端口）→ 预热（headless Chrome 跑一遍 vite 依赖优化，防冷启动中途重载）
    → 起 app（test-hooks 注入：种偏好/灌夹具/挂 agentMock）→ 读 assistant-api.json 拿 token
    → health → POST「在 A1 写入 123」→ 轮询 messages 看确认卡 → POST「确认」
    → 断言 A1=123（app 内断言，经 test-hooks 上报）且回执在消息里
    → POST「把 B2:C3 加粗」→ 确认卡 → POST「取消」→ 断言没加粗（确认流转的取消分支）
    → 鉴权/参数负例（401/400/404）

模型全程走 __SHEETPI__.agentMock（不花 key，不碰真实 LLM）。
运行：/usr/bin/python3 scripts/e2e_assistant_api.py   （websocket-client 不是本脚本依赖，系统 python3 即可）
依赖：本机 Chrome（预热用）、Rust 工具链。
"""
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# dev 实例用独立 identifier：本机若在跑正式版 SheetPi（同名 identifier），单实例插件会把
# 第二个进程踢掉。测试完不留任何痕迹（正式版的配置文件路径见 docs/assistant-api.md）。
API_IDENTIFIER = "com.hz.sheetpi.apitest"
CONFIG_REL = Path(f"Library/Application Support/{API_IDENTIFIER}/assistant-api.json")
TEST_OUT = Path(tempfile.gettempdir()) / f"sheetpi-api-e2e-{os.getpid()}.out"
INJECT_JS = Path(tempfile.gettempdir()) / f"sheetpi-api-e2e-{os.getpid()}.inject.js"

INJECT_SCRIPT = r"""
(() => {
  if (window.__API_E2E_RUNNING__) return;
  window.__API_E2E_RUNNING__ = true;
  const report = (o) => { try { window.__TAURI_INTERNALS__.invoke("sheetpi_test_event", { payload: JSON.stringify(o) }); } catch (e) {} };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms, step = 250) => { const t = Date.now(); while (Date.now() - t < ms) { let v = null; try { v = fn(); } catch (e) {} if (v) return v; await sleep(step); } return null; };

  // 首次注入：无条件种本轮测试要的偏好（审批模式→写操作必弹确认卡；中文界面；保留历史），
  // 再重载生效。sessionStorage 标记防止重载后死循环；用户真实偏好不受影响（测完不走还原，
  // 因为这里的写入只发生在 CFFIXED_USER_HOME 隔离的 WebView 数据目录里）。
  if (!sessionStorage.getItem("__API_E2E_SEEDED__")) {
    sessionStorage.setItem("__API_E2E_SEEDED__", "1");
    localStorage.setItem("sheetpi.ai.prefs.v1", JSON.stringify({ permissionMode: "approve", keepHistory: true }));
    localStorage.setItem("sheetpi.ui.lang", "zh-CN");
    report({ type: "restart" });
    location.reload();
    return;
  }
  report({ type: "started" });
  (async () => {
    const S = await until(() => (window.__SHEETPI__ && window.__SHEETPI__.api && window.__SHEETPI__.xlsxToSnapshot) ? window.__SHEETPI__ : null, 60000);
    if (!S) return report({ type: "result", phase: "setup", value: "no-hooks" });
    try {
      const buf = await fetch("/test-assets/test.xlsx").then((r) => r.arrayBuffer());
      const snap = await S.xlsxToSnapshot(buf);
      await S.loadSnapshot(snap, "api-e2e.xlsx", null);
    } catch (e) { return report({ type: "result", phase: "setup", value: String(e && e.message || e).slice(0, 200) }); }
    await sleep(1000);
    // 假模型（与单测同一口径）：按最后一条 user 文本路由任务；工具结果回来就给收尾正文
    S.agentMock = async (opts) => {
      const msgs = opts.messages || [];
      const last = msgs[msgs.length - 1] || {};
      if (last.role === "tool") {
        const cancelled = String(last.content || "").includes("cancelled");
        return { choices: [{ message: { role: "assistant", content: cancelled ? "已取消。" : "已完成。" } }] };
      }
      let text = "";
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].role === "user") { text = typeof msgs[i].content === "string" ? msgs[i].content : ""; break; }
      }
      // B1：面板关着发的这条走纯回复路径（不触发写操作），用于验证重开面板后的会话连续性
      if (/面板关后再来一条/.test(text)) return { choices: [{ message: { role: "assistant", content: "好的。" } }] };
      // Y2：切换指令本身只回一句话；真正的换文档由本脚本在 DOM 里看到这条指令后执行
      if (/请切换到第二个文档/.test(text)) return { choices: [{ message: { role: "assistant", content: "好的，正在切换。" } }] };
      // Y1：免选项澄清卡——模型问一个 options:[] 的问题，外部代理用自由文本回答
      if (/问问我/.test(text)) {
        const askCall = { id: "call-ask", type: "function", function: { name: "ask_user", arguments: JSON.stringify({ question: "用哪个口径？", options: [] }) } };
        return { choices: [{ message: { role: "assistant", content: null, tool_calls: [askCall] } }] };
      }
      // Y7：模拟模型故障——send 的 catch 会把失败写进流水（status 条目）与错误态
      if (/模型故障/.test(text)) { throw new Error("mock-model-down"); }
      const call = /加粗/.test(text)
        ? { id: "call-bold", type: "function", function: { name: "task", arguments: JSON.stringify({ task: "format-style", params: { range: "B2:C3", style: { bold: true } } }) } }
        : /C4/.test(text)
          ? { id: "call-c4", type: "function", function: { name: "task", arguments: JSON.stringify({ task: "write-range", params: { range: "C4", values: [[7]] } }) } }
          : { id: "call-write", type: "function", function: { name: "task", arguments: JSON.stringify({ task: "write-range", params: { range: "A1", values: [[123]] } }) } };
      return { choices: [{ message: { role: "assistant", content: null, tool_calls: [call] } }] };
    };
    report({ type: "ready" });
    // 阶段 1：外部代理确认之后写入才生效 → A1 == 123
    const phase1 = await until(() => { try { return S.api.getActiveWorkbook().getActiveSheet().getRange("A1").getValue() === 123 ? "ok" : null; } catch (e) { return null; } }, 180000);
    report({ type: "result", phase: "write-a1", value: phase1 || "timeout" });
    // 阶段 2：外部代理走「取消」流转 → 面板出现已取消，B2:C3 没被加粗
    const cancelSeen = await until(() => {
      const t = [...document.querySelectorAll(".agent-msg")].map((n) => n.textContent || "").join("\n");
      return t.includes("已取消") ? "ok" : null;
    }, 180000);
    let bold = "unknown";
    try { bold = !!S.api.getActiveWorkbook().getActiveSheet().getRange(2, 2, 1, 1).getCellStyle().bold; } catch (e) { bold = String(e && e.message || e).slice(0, 80); }
    report({ type: "result", phase: "cancel-bold", value: cancelSeen ? (bold === false ? "ok" : `bold=${bold}`) : "timeout" });
    // 阶段 3（Y5）：确认卡挂着时发英文「OK」也要能确认 → C4 == 7
    const phase3 = await until(() => { try { return S.api.getActiveWorkbook().getActiveSheet().getRange("C4").getValue() === 7 ? "ok" : null; } catch (e) { return null; } }, 180000);
    report({ type: "result", phase: "ok-confirm", value: phase3 || "timeout" });
    // 阶段 4（B1）：等外部代理跑完后续轮次（口径 B 回执出现在面板），然后关掉面板——
    // 下一轮外部代理就要从「面板关着 + 有历史会话」的状态发第一条，桥必须在恢复完成前排队
    await until(() => {
      const t = [...document.querySelectorAll(".agent-msg")].map((n) => n.textContent || "").join("\n");
      return t.includes("口径 B") ? "ok" : null;
    }, 300000);
    await sleep(1500);   // 等落盘防抖（600ms）走完，恢复才有完整数据可比
    const closeBtn = document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]');
    if (closeBtn) closeBtn.click();
    const closed = await until(() => !document.querySelector(".agent-inputbox") ? "ok" : null, 10000);
    report({ type: "result", phase: "panel-closed", value: closed || "still-open" });
    // 阶段 5（Y2）：等外部代理发「切换」指令（出现在面板 DOM），然后开第二个文档——
    // 会话要跟着文档走：doc2 是新会话，doc1 的会话原地不动
    await until(() => {
      const t = [...document.querySelectorAll(".agent-msg")].map((n) => n.textContent || "").join("\n");
      return t.includes("请切换到第二个文档") ? "ok" : null;
    }, 300000);
    try {
      const buf2 = await fetch("/test-assets/test.xlsx").then((r) => r.arrayBuffer());
      const snap2 = await S.xlsxToSnapshot(buf2);
      await S.loadSnapshot(snap2, "api-e2e-2.xlsx", null);
    } catch (e) { report({ type: "result", phase: "doc-switched", value: String(e && e.message || e).slice(0, 120) }); return; }
    await sleep(1800);   // 会话切换 + 落盘防抖
    report({ type: "result", phase: "doc-switched", value: "ok" });
    // 阶段 6（Y2）：doc2 上的写流程走完 → doc2 自己的 A1 == 123（不是 doc1 那本的延续）
    // 不用 wb.getName() 当门：doc 显示名（addDoc 的 uniqueName）≠ 快照内部名（wb.getName()）。
    // doc2 的 A1 起始为空，==123 只可能是它自己那轮写入，不需要再核对名字。
    const phase6 = await until(() => {
      try {
        const wb = S.api.getActiveWorkbook();
        if (!wb || !(S.docs() || []).some((d) => d.name === "api-e2e-2.xlsx" && d.loaded)) return null;
        return wb.getActiveSheet().getRange("A1").getValue() === 123 ? "ok" : null;
      } catch (e) { return null; }
    }, 240000);
    report({ type: "result", phase: "doc2-write", value: phase6 || "timeout" });
    report({ type: "done2" });
  })();
})();
"""

ok, fail = [], []

def check(cond, msg):
    (ok if cond else fail).append(msg)
    print(("ok: " if cond else "FAIL: ") + msg, flush=True)

def free_port(start):
    port = start
    while True:
        s = socket.socket()
        try:
            s.bind(("127.0.0.1", port))
            s.close()
            return port
        except OSError:
            s.close()
            port += 1

def http(method, path, body=None, token=None, timeout=15):
    url = f"http://127.0.0.1:{E2E['api_port']}{path}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    if data:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status, json.loads(res.read().decode())
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode())
        except Exception:
            return e.code, {}

def receipt_dict(m):
    """回执 result 可能是对象也可能是非 JSON 字符串：只把对象当结构化回执用"""
    r = (m.get("receipt") or {}).get("result")
    return r if isinstance(r, dict) else {}

def poll(fn, timeout_s, step=0.6):
    deadline = time.time() + timeout_s
    last = None
    while time.time() < deadline:
        last = fn()
        if last:
            return last
        time.sleep(step)
    return None

E2E = {"api_port": 0}

def wait_test_line(kind, phase=None, timeout_s=200):
    deadline = time.time() + timeout_s
    hit = None
    while time.time() < deadline:
        if TEST_OUT.exists():
            for line in TEST_OUT.read_text().splitlines():
                try:
                    o = json.loads(line)
                except Exception:
                    continue
                if o.get("type") == kind and (phase is None or o.get("phase") == phase):
                    hit = o  # 取最后一条
        if hit is not None:
            return hit
        time.sleep(0.5)
    return None

def main():
    if shutil.which("cargo") is None:
        print("需要 Rust 工具链（cargo）"); sys.exit(2)
    running = subprocess.run(["pgrep", "-f", r"target/debug/sheetpi|target/release/bundle.*MacOS/sheetpi"], capture_output=True)
    if running.returncode == 0:
        print("已有别的测试实例在跑，先退出再跑"); sys.exit(2)

    ROOT = Path(__file__).resolve().parent.parent
    port = free_port(5198)
    tmp = Path(tempfile.mkdtemp(prefix="sheetpi-api-e2e-"))
    proc_vite = proc_app = None
    cfg_file = Path.home() / CONFIG_REL
    before = cfg_file.read_text() if cfg_file.exists() else None
    cfg_backup = tmp / "assistant-api.json.before"
    if before is not None:
        cfg_backup.write_text(before)
        cfg_file.unlink()
    try:
        INJECT_JS.write_text(INJECT_SCRIPT)
        syntax = subprocess.run(["node", "--check", str(INJECT_JS)], capture_output=True, text=True)
        check(syntax.returncode == 0, f"注入脚本 JS 语法自检（{syntax.stderr.strip().splitlines()[:1]}）")
        if syntax.returncode != 0:
            print(syntax.stderr); return
        if TEST_OUT.exists():
            TEST_OUT.unlink()

        # 1) vite dev（直接 node 起：pnpm 会拒绝软链 node_modules）
        print(f"[*] vite dev :{port}", flush=True)
        proc_vite = subprocess.Popen(
            ["node", "node_modules/vite/bin/vite.js", "--port", str(port), "--strictPort", "--host", "127.0.0.1"],
            cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            start_new_session=True)
        up = poll(lambda: _get(f"http://127.0.0.1:{port}/") is not None, 30, 0.5)
        check(up, f"vite dev 起来了（:{port}）")

        # 2) 预热：headless Chrome 把依赖优化跑完（防冷启动中途 reload 打断注入脚本）
        chrome = shutil.which("chrome") or "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        if Path(chrome).exists():
            profile = tmp / "chrome"
            warm = subprocess.run([
                chrome, "--headless=new", "--no-sandbox", "--disable-gpu", "--mute-audio",
                f"--user-data-dir={profile}", "--virtual-time-budget=20000",
                f"http://127.0.0.1:{port}/",
            ], capture_output=True, timeout=120)
            check(warm.returncode == 0, "预热跑完（vite 依赖优化已就绪）")
        else:
            print("[!] 没找到 Chrome，跳过预热（冷启动可能慢一点）")

        # 3) 起 app：test-hooks 注入 + devUrl 指到隔离端口；配置文件落在真实应用配置目录
        print("[*] 启动 app（tauri dev，test-hooks）…", flush=True)
        app_env = dict(os.environ)
        # WebView 数据目录隔离：全新的 localStorage / IndexedDB，不碰、也不受用户真实数据影响
        app_env["CFFIXED_USER_HOME"] = str(tmp)
        # 注入通道（src-tauri/src/test_hooks.rs）：没有这两个变量 test_hooks 会静默不装
        app_env["SHEETPI_TEST_SCRIPT"] = str(INJECT_JS)
        app_env["SHEETPI_TEST_OUT"] = str(TEST_OUT)
        proc_app = subprocess.Popen(
            ["pnpm", "tauri", "dev", "--features", "test-hooks",
             "--config", json.dumps({"build": {"beforeDevCommand": "", "devUrl": f"http://127.0.0.1:{port}"}, "identifier": API_IDENTIFIER})],
            cwd=str(ROOT), env=app_env, stdout=open(tmp / "app.log", "w"), stderr=subprocess.STDOUT,
            start_new_session=True)
        # 编译可能要几分钟
        got = poll(lambda: cfg_file.exists() and _read_cfg(cfg_file) is not None, 900, 2)
        check(got is not None, f"assistant-api.json 已生成（{cfg_file}）")
        if not got:
            print((tmp / "app.log").read_text()[-3000:]); return
        cfg = _read_cfg(cfg_file)
        E2E["api_port"] = cfg["port"]
        check(bool(cfg.get("token")), "配置文件里有 token")
        check(cfg["port"] > 0, f"配置文件里有端口 {cfg['port']}")

        # 4) health 免鉴权
        st, health = http("GET", "/v1/health")
        check(st == 200 and health.get("ok") is True, f"health 200 ok（bridge={health.get('bridge')}）")
        check("token" not in json.dumps(health), "health 不泄露 token")
        check(health.get("configPath") == str(cfg_file), "health 指向配置文件路径")
        # webview 桥就绪 + 夹具灌好：activeDoc.name == api-e2e.xlsx
        doc = poll(lambda: (lambda h: h.get("activeDoc") if h.get("bridge") == "ready" and (h.get("activeDoc") or {}).get("name") == "api-e2e.xlsx" else None)(
            http("GET", "/v1/health")[1]), 120)
        check(doc is not None, f"桥就绪且活动文档是夹具（activeDoc={health.get('activeDoc')}）")
        doc_id = (doc or {}).get("id", "")

        # 5) 写操作要 token
        st, _ = http("POST", "/v1/message", {"text": "hi"})
        check(st == 401, "POST /v1/message 不带 token → 401")
        st, _ = http("POST", "/v1/message", {"text": "hi"}, token="wrong")
        check(st == 401, "POST /v1/message 错 token → 401")
        st, _ = http("GET", "/v1/messages")
        check(st == 401, "GET /v1/messages 不带 token → 401")
        st, body = http("GET", "/v1/messages?since=abc", token=cfg["token"])
        check(st == 400, "GET /v1/messages?since=abc → 400")
        st, _ = http("GET", "/v1/nope", token=cfg["token"])
        check(st == 404, "未知端点 → 404")

        # 6) 注入脚本就绪（夹具 + mock 挂好）
        check(wait_test_line("ready", timeout_s=120) is not None, "注入脚本 ready（夹具 + agentMock 挂好）")

        # 7) POST 消息 → 确认卡可见 → 确认 → A1=123 + 回执在消息里
        st, sent = http("POST", "/v1/message", {"text": "在 A1 写入 123"}, token=cfg["token"])
        check(st == 200 and sent.get("ok") is True and sent.get("messageId"), f"POST message 200，messageId={sent.get('messageId')}")
        check(sent.get("docId") == doc_id, "返回当前活动文档 docId")

        def get_msgs(since=0):
            st, b = http("GET", "/v1/messages", token=cfg["token"]) if since == 0 else http("GET", f"/v1/messages?since={since}", token=cfg["token"])
            return b if st == 200 else None

        pend = poll(lambda: (get_msgs() or {}).get("pendingConfirm"), 30)
        check(pend is not None, "确认卡在 messages 里可见（pendingConfirm）")
        check(bool(pend and pend.get("confirmId")) and pend.get("name") == "task", f"pendingConfirm 带 confirmId/工具名（{pend and pend.get('confirmId')}）")
        check((pend or {}).get("args", {}).get("task") == "write-range", "pendingConfirm 带原参数（write-range）")
        busy_while_pending = (get_msgs() or {}).get("busy") is True
        check(busy_while_pending, "等待确认时 busy=true（普通新消息会被拒）")
        st, blocked = http("POST", "/v1/message", {"text": "顺便把 C4 也写了"}, token=cfg["token"])
        check(st == 409 and blocked.get("error") == "confirm_pending", "等待确认时发普通消息 → 409 confirm_pending")
        st, _ = http("POST", "/v1/message", {"text": "确认"}, token=cfg["token"])
        check(st == 200, "POST「确认」被收下")

        def write_done():
            b = get_msgs()
            if not b:
                return None
            msgs = b.get("messages") or []
            user_ok = any(m.get("messageId") == sent.get("messageId") for m in msgs)
            # write-range 的回执是 {written, range, sheet, _hint…}（没有 ok 字段），written>=1 即执行成功
            receipt_ok = any(m.get("role") == "tool" and receipt_dict(m).get("written", 0) >= 1
                             and (m.get("receipt") or {}).get("args", {}).get("task") == "write-range" for m in msgs)
            reply_ok = any(m.get("role") == "assistant" and "已完成" in (m.get("text") or "") for m in msgs)
            no_pending = not b.get("pendingConfirm")
            return b if (user_ok and receipt_ok and reply_ok and no_pending and b.get("busy") is False) else None

        done = poll(write_done, 60)
        check(done is not None, "确认后：回执完成 + 收尾回复 + 确认卡消失（全在 messages 里可观察到）")
        if done:
            user_msg = next((m for m in done["messages"] if m.get("messageId") == sent.get("messageId")), None)
            check(user_msg is not None and user_msg.get("role") == "user", "API 发进去的那条用户消息带 messageId（可对账）")
            check(done.get("cursor", 0) >= (user_msg or {}).get("seq", 0), "cursor 覆盖到最新条目")
            since_body = get_msgs(since=(user_msg or {}).get("seq", 0))
            check(since_body is not None and all(m.get("seq", 0) > (user_msg or {}).get("seq", 0) for m in since_body.get("messages", [])),
                  "since=游标 只回新增（增量拉取）")
        phase1 = wait_test_line("result", "write-a1", 60)
        check(phase1 is not None and phase1.get("value") == "ok", f"app 内断言：A1 == 123（{phase1 and phase1.get('value')}）")

        # 8) 第二条写操作：确认卡的取消流转
        st, sent2 = http("POST", "/v1/message", {"text": "把 B2:C3 加粗"}, token=cfg["token"])
        check(st == 200, "第二条 POST message 200")
        pend2 = poll(lambda: (get_msgs() or {}).get("pendingConfirm"), 30)
        check(pend2 is not None and pend2.get("confirmId") != (pend or {}).get("confirmId"),
              f"第二张确认卡可见且 confirmId 不同（{pend2 and pend2.get('confirmId')}）")
        st, _ = http("POST", "/v1/message", {"text": "取消"}, token=cfg["token"])
        check(st == 200, "POST「取消」被收下")

        def cancel_done():
            b = get_msgs()
            if not b:
                return None
            msgs = b.get("messages") or []
            # 取消的 UI 回执是本地化文本「已取消」（结构化 {cancelled:true} 只进模型历史，不上屏）——
            # 外部代理判读取消靠：卡片消失 + 回执/回复里出现取消字样
            cancelled = any(m.get("role") == "tool" and ("取消" in str((m.get("receipt") or {}).get("result") or "")
                             or receipt_dict(m).get("cancelled") is True) for m in msgs)
            reply = any(m.get("role") == "assistant" and "已取消" in (m.get("text") or "") for m in msgs)
            return b if (cancelled and reply and not b.get("pendingConfirm") and b.get("busy") is False) else None

        check(poll(cancel_done, 60) is not None, "取消后：cancelled 回执 + 已取消回复 + 卡片消失")
        phase2 = wait_test_line("result", "cancel-bold", 60)
        check(phase2 is not None and phase2.get("value") == "ok", f"app 内断言：B2 没被加粗（{phase2 and phase2.get('value')}）")

        # 8b) Y5：确认卡挂着时发英文「OK」也能确认 → C4 == 7
        st, sent3 = http("POST", "/v1/message", {"text": "请把 C4 写成 7"}, token=cfg["token"])
        check(st == 200, "第三条 POST message（C4）200")
        pend3 = poll(lambda: (get_msgs() or {}).get("pendingConfirm"), 30)
        check(pend3 is not None, "第三张确认卡可见")
        st, _ = http("POST", "/v1/message", {"text": "OK"}, token=cfg["token"])
        check(st == 200, "POST 英文「OK」被收下（不再 409）")

        def ok_confirm_done():
            b = get_msgs()
            if not b:
                return None
            msgs = b.get("messages") or []
            receipt = any(m.get("role") == "tool" and receipt_dict(m).get("written", 0) >= 1
                          and (m.get("receipt") or {}).get("args", {}).get("params", {}).get("range") == "C4" for m in msgs)
            return b if (receipt and not b.get("pendingConfirm") and b.get("busy") is False) else None

        check(poll(ok_confirm_done, 60) is not None, "英文 OK 确认后：C4 回执完成 + 卡片消失")
        phase3 = wait_test_line("result", "ok-confirm", 60)
        check(phase3 is not None and phase3.get("value") == "ok", f"app 内断言：C4 == 7（{phase3 and phase3.get('value')}）")

        # 8c) Y1：免选项澄清卡——自由文本就是回答（不再是 409 死锁）
        st, sent4 = http("POST", "/v1/message", {"text": "问问我口径的事"}, token=cfg["token"])
        check(st == 200, "第四条 POST message（触发 ask_user）200")
        ask = poll(lambda: (get_msgs() or {}).get("pendingAsk"), 30)
        check(ask is not None and ask.get("options") == [], f"免选项澄清卡可见（{ask and ask.get('question')}）")
        st, answered = http("POST", "/v1/message", {"text": "用近三年口径"}, token=cfg["token"])
        check(st == 200 and answered.get("ok") is True and answered.get("askAnswered") is True,
              f"自由文本回答被收下（askAnswered={answered.get('askAnswered')}，messageId={answered.get('messageId')}）")

        def ask_done():
            b = get_msgs()
            if not b:
                return None
            msgs = b.get("messages") or []
            chosen = any(m.get("role") == "tool" and receipt_dict(m).get("chosen") == "用近三年口径" for m in msgs)
            return b if (chosen and not b.get("pendingAsk") and b.get("busy") is False) else None

        check(poll(ask_done, 60) is not None, "回答送达：回执 chosen=回答原文 + 澄清卡消失")

        # 8d) Y7：模型抛错对 API 可见（lastError + 流水 status 条目），下一轮恢复
        st, sent5 = http("POST", "/v1/message", {"text": "模拟一次模型故障"}, token=cfg["token"])
        check(st == 200, "模型故障那条 POST 仍 200（入队即回）")

        def fail_round():
            b = get_msgs()
            if not b or not b.get("lastError"):
                return None
            msgs = b.get("messages") or []
            status = any(m.get("role") == "status" and "mock-model-down" in (m.get("text") or "") for m in msgs)
            busy_gone = b.get("busy") is False
            return b if (status and busy_gone) else None

        check(poll(fail_round, 60) is not None, "模型抛错：lastError 可见 + 流水有 status 条目 + busy 回落")
        st, sent6 = http("POST", "/v1/message", {"text": "再问问我口径"}, token=cfg["token"])
        check(st == 200, "故障后下一条 POST 正常收下")
        ask2 = poll(lambda: (get_msgs() or {}).get("pendingAsk"), 30)
        check(ask2 is not None, "故障后澄清卡照常挂起")
        st, answered2 = http("POST", "/v1/message", {"text": "口径 B"}, token=cfg["token"])
        check(st == 200 and answered2.get("askAnswered") is True, "故障后回答照常收下")

        def recovered():
            b = get_msgs()
            if not b:
                return None
            msgs = b.get("messages") or []
            chosen = any(m.get("role") == "tool" and receipt_dict(m).get("chosen") == "口径 B" for m in msgs)
            return b if (chosen and not b.get("lastError") and not b.get("pendingAsk") and b.get("busy") is False) else None

        check(poll(recovered, 60) is not None, "下一轮成功后 lastError 清空（恢复可判读）")

        # 8e) B1：面板关着（有历史会话）发第一条——桥等恢复完成再发，消息不会被替换掉
        closed = wait_test_line("result", "panel-closed", 60)
        check(closed is not None and closed.get("value") == "ok", f"注入脚本已关掉面板（{closed and closed.get('value')}）")
        time.sleep(1.0)   # 落盘防抖走完
        conv1 = sent.get("conversationId")
        st, sent7 = http("POST", "/v1/message", {"text": "面板关后再来一条"}, token=cfg["token"])
        check(st == 200 and sent7.get("conversationId") == conv1,
              f"重开面板后消息落回同一本会话（conv1={conv1}，本次={sent7.get('conversationId')}）")

        def reopened_ok():
            b = get_msgs()
            if not b:
                return None
            msgs = b.get("messages") or []
            old_kept = any(m.get("messageId") == sent.get("messageId") for m in msgs)
            user_new = any(m.get("role") == "user" and "面板关后再来一条" in (m.get("text") or "") and m.get("messageId") == sent7.get("messageId") for m in msgs)
            reply = any(m.get("role") == "assistant" and "好的。" in (m.get("text") or "") for m in msgs)
            return b if (old_kept and user_new and reply and b.get("busy") is False) else None

        check(poll(reopened_ok, 60) is not None, "关面板后的第一条消息完整落账：旧消息未丢、新消息带 messageId、回复到位")

        # 8f) Y2：切到第二个文档——会话跟着文档走（新文档新会话 + reset 信号），doc1 原地不动
        st, sent8 = http("POST", "/v1/message", {"text": "请切换到第二个文档"}, token=cfg["token"])
        check(st == 200, "切换指令 POST 200")
        switched = wait_test_line("result", "doc-switched", 120)
        check(switched is not None and switched.get("value") == "ok", f"注入脚本已打开第二个文档（{switched and switched.get('value')}）")

        def doc2_fresh():
            b = get_msgs()
            if not b or not b.get("reset"):
                return None
            if b.get("conversationId") == conv1:
                return None
            return b

        b2 = poll(doc2_fresh, 30)
        check(b2 is not None, "切到 doc2：新会话 + reset 信号（旧游标作废，外部代理可判读）")
        st, sent9 = http("POST", "/v1/message", {"text": "在 A1 写入 123"}, token=cfg["token"])
        check(st == 200 and sent9.get("docId") != doc_id, "doc2 上 POST 写入 200，docId 已是新文档")
        pend4 = poll(lambda: (get_msgs() or {}).get("pendingConfirm"), 30)
        check(pend4 is not None, "doc2 写入确认卡可见")
        st, _ = http("POST", "/v1/message", {"text": "确认"}, token=cfg["token"])
        check(st == 200, "doc2 确认收下")
        phase6 = wait_test_line("result", "doc2-write", 90)
        check(phase6 is not None and phase6.get("value") == "ok", f"app 内断言：doc2 自己的 A1 == 123（{phase6 and phase6.get('value')}）")
        # doc1 的会话还在自己名下（按 docId 读持久层：隔离性）
        st1, b1docs = http("GET", f"/v1/messages?docId={doc_id}&since=0", token=cfg["token"])
        doc1_kept = st1 == 200 and b1docs.get("live") is False and b1docs.get("known") is True \
            and any(m.get("messageId") == sent.get("messageId") for m in b1docs.get("messages") or [])
        check(doc1_kept, "按 docId 读 doc1：它自己的会话原样都在（不串 doc2、live:false 已知）")
        st, body9 = http("POST", "/v1/message", {"text": "hi", "docId": doc_id}, token=cfg["token"])
        check(st == 409 and body9.get("error") == "doc_not_active", "doc1 现在不是活动文档 → 409 doc_not_active（真实 docId）")

        # 9) 参数校验负例（不碰模型）
        st, body = http("POST", "/v1/message", {}, token=cfg["token"])
        check(st == 400 and body.get("error") == "missing_text", "空 body → 400 missing_text")
        st, body = http("POST", "/v1/message", {"text": "  "}, token=cfg["token"])
        check(st == 400 and body.get("error") == "empty_text", "纯空白 text → 400 empty_text")
        st, body = http("POST", "/v1/message", {"text": "hi", "docId": "not-the-active-doc"}, token=cfg["token"])
        check(st == 409 and body.get("error") == "doc_not_active", f"docId 不是活动文档 → 409 doc_not_active（activeDocId={body.get('activeDocId')}）")

        print(f"\n结果: {len(ok)} ok, {len(fail)} FAIL")
        for m in fail:
            print("FAIL:", m)
        return 1 if fail else 0
    finally:
        for p in (proc_app, proc_vite):
            if p and p.poll() is None:
                try:
                    os.killpg(os.getpgid(p.pid), signal.SIGTERM)
                except Exception:
                    p.terminate()
        time.sleep(2)
        for p in (proc_app, proc_vite):
            if p and p.poll() is None:
                try:
                    os.killpg(os.getpgid(p.pid), signal.SIGKILL)
                except Exception:
                    pass
        if before is not None:
            cfg_file.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(cfg_backup, cfg_file)
        shutil.rmtree(tmp, ignore_errors=True)

def _get(url):
    try:
        with urllib.request.urlopen(url, timeout=3) as res:
            return res.status
    except Exception:
        return None

def _read_cfg(path):
    try:
        cfg = json.loads(path.read_text())
        return cfg if cfg.get("ok") and cfg.get("port") and cfg.get("token") else None
    except Exception:
        return None

if __name__ == "__main__":
    sys.exit(main())
