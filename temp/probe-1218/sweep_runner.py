"""全功能 sweep runner：逐项发消息 → 抓新消息里的工具卡 → 判 ok/FAIL → 记录。"""
import json, sys, time
sys.path.insert(0, os_dir := r"C:/Users/34974/orca/workspaces/sheetpi/sheetpi-pv2/temp/probe-1218")
import assistant_driver as D

LOG = []

def _snapshot_msgs():
    return D.js("""(() => {
      const sb = document.querySelector('.agent-sidebar');
      if (!sb) return [];
      return [...sb.querySelectorAll('.agent-msg')].map(m => ({
        cls: m.className,
        text: (m.textContent || '').trim().slice(0, 400),
      }));
    })()""")

def run_case(case_id, msg, wait=300, expect_confirm=False, confirm_pick=None):
    """跑一个用例：发消息 → 抓新增工具卡 → 归类 ok/FAIL。"""
    before = _snapshot_msgs()
    n_before = len(before)
    r = D.send_message(msg, max_wait=wait, expect_confirm=expect_confirm)
    if r.get("confirm"):
        # 有卡：按语义点（执行优先，其次 Sheet1，再其次含「表头保持/第 2 行」的选项）
        pick = D.js("""(() => {
          const card = document.querySelector('.agent-confirm');
          if (!card) return null;
          const btns = [...card.querySelectorAll('button')].map(b => ({ e: b, t: (b.textContent || '').trim() }));
          const pick = btns.find(b => b.t === '执行' || b.t === '确认') || btns.find(b => b.t.includes('Sheet1'))
            || btns.find(b => b.t.includes('表头保持') || b.t.includes('第 2 行') || b.t.includes('移到第 2 行'));
          const chosen = pick || btns[0];
          if (!chosen) return { all: btns.map(b => b.t) };
          const b = chosen.e.getBoundingClientRect();
          ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(t => {
            chosen.e.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window, clientX: b.left + 10, clientY: b.top + 10 }));
          });
          return { clicked: chosen.t, fallback: !pick };
        })()""")
        print("  card:", json.dumps(pick, ensure_ascii=False)[:200])
        time.sleep(3)
        # 卡点完后轮询等最终回复（不发「继续」浪费轮次）
        t0 = time.time()
        prev = None
        stable = 0
        while time.time() - t0 < 180:
            st = D.js("""(() => {
              const sb = document.querySelector('.agent-sidebar');
              const msgs = [...sb.querySelectorAll('.agent-msg')];
              const last = msgs[msgs.length - 1];
              return { cls: last ? last.className : '', text: last ? (last.textContent || '').trim().replace(/^AI复制/, '').slice(-300) : '' };
            })()""")
            if "assistant" in st.get("cls", "") and st.get("text") and "正在思考" not in st["text"]:
                if st["text"] == prev:
                    stable += 1
                    if stable >= 3:
                        r = { "text": st["text"], "confirm": False }
                        break
                else:
                    stable = 0
                prev = st["text"]
            time.sleep(1.0)
    time.sleep(1.5)
    after = _snapshot_msgs()
    new = after[n_before:]
    tool_cards = [m["text"] for m in new if "tool" in m.get("cls", "")]
    tool_errors = [t for t in tool_cards if "tool-error" in t or "工具失败" in t]
    tasks_used = []
    for t in tool_cards:
        import re
        for m2 in re.findall(r'\\"task\\":\\"([a-z0-9-]+)\\"', t) + re.findall(r'"task":"([a-z0-9-]+)"', t) + re.findall(r'工具([a-z0-9-]+)\{', t):
            if m2 not in tasks_used:
                tasks_used.append(m2)
    last_assistant = ""
    for m in reversed(new):
        if "assistant" in m.get("cls", ""):
            last_assistant = m["text"].replace("AI复制", "")
            break
    ok = any(t not in tool_errors for t in tool_cards)
    entry = {
        "id": case_id, "ok": ok, "tasks": tasks_used,
        "errors": [t[:160] for t in tool_errors],
        "reply": last_assistant[:200],
        "confirm": r.get("confirm", False),
    }
    LOG.append(entry)
    print(("ok  " if ok else "FAIL"), case_id, "| tasks:", tasks_used, "|", last_assistant[:80])
    if tool_errors:
        print("     err:", entry["errors"])
    return entry

def flush_log(path):
    import io
    with io.open(path, "w", encoding="utf-8") as f:
        for e in LOG:
            f.write(json.dumps(e, ensure_ascii=False) + "\n")
    print("log ->", path, f"({sum(1 for e in LOG if e['ok'])} ok / {sum(1 for e in LOG if not e['ok'])} FAIL)")

def new_doc_with_tsv(tsv):
    r = D.js("""(() => {
      const b = [...document.querySelectorAll('button.icon-btn')].find(x => (x.title || '').startsWith('新建'));
      b?.click();
      return 1;
    })()""")
    time.sleep(3)
    D.js("""(() => {
      const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').includes('放弃'));
      if (b && document.body.textContent.includes('检测到未保存的备份')) b.click();
      return 1;
    })()""")
    time.sleep(1)
    D.calibrate_a1()
    D.js("""(async (tsv) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', tsv);
      const target = document.activeElement || document.querySelector('#univer-container');
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 700));
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return 1;
    })""" + "(" + json.dumps(tsv) + ")")
    time.sleep(2)
