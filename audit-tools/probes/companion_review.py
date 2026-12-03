#!/usr/bin/env python3
"""AI 伴随 · 协调者的独立审核探针（2026-11-25）。

按契约写、不看实现：只认 .companion-strip / .companion-chip / .companion-mute / .companion-close
和 dev 钩子 __SHEETPI__.companion（state / cellAt / probe / cooldown / focus / reset）。
全部用真实的鼠标事件（CDP Input.dispatchMouseEvent）；合成的 dispatchEvent 不经过 elementFromPoint，测不了悬停。
单元格的“标准答案”取自 Univer 自己的渲染骨架（getRowHeight / getColWidth + 主视口滚动量），不经过被测代码。
模型一律用假模型 __SHEETPI__.agentMock，并在里面数请求次数、留消息原文。

静音：经 harness.launch_chrome 启动；不打开语音面板。
用法：.venv/bin/python3 audit-tools/probes/companion_review.py [步骤名...]
输出：ok: / FAIL: 行；截图和结果写 audit-tools/evidence/results/companion_review/
"""
import json, sys, time, traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from harness import PRELUDE, URL, dispose, launch_chrome  # noqa: E402

PROJ = Path(__file__).resolve().parents[2]
OUT = PROJ / "audit-tools" / "evidence" / "results" / "companion_review"
PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
STEPS = {}


def step(name):
    def deco(fn):
        STEPS[name] = fn
        return fn
    return deco


# 页面里的辅助函数（与被测代码无关）
HELPERS = r"""
window.__rv = {
  reqs: [],
  strip() {
    const s = document.querySelector('.companion-strip'); if (!s) return null;
    const r = s.getBoundingClientRect();
    return { kind: s.dataset.kind, expanded: s.classList.contains('companion-expanded'), x: r.left + r.width / 2, y: r.top + r.height / 2, l: r.left, t: r.top, w: r.width, h: r.height,
      chips: [...s.querySelectorAll('.companion-chip')].map((b) => b.textContent.trim()), text: s.textContent.trim() };
  },
  chip(label) { const b = [...document.querySelectorAll('.companion-strip .companion-chip')].find((e) => e.textContent.trim() === label); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; },
  ctl(sel, dx = 0, dy = 0) { const b = document.querySelector(sel); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2 + dx, y: r.top + r.height / 2 + dy, l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; },
  mock(how) {
    window.__SHEETPI__.agentMock = async (req) => {
      window.__rv.reqs.push(req);
      if (how === 'hang') return new Promise((res) => { window.__rv._resolve = res; });
      return { choices: [{ message: { role: 'assistant', content: '（假模型）好的' } }] };
    };
  },
  reqReset() { window.__rv.reqs = []; },
  lastUser() {
    for (let i = window.__rv.reqs.length - 1; i >= 0; i--) {
      const u = [...window.__rv.reqs[i].messages].reverse().find((m) => m.role === 'user');
      if (u) return typeof u.content === 'string' ? u.content : JSON.stringify(u.content);
    }
    return '';
  },
  say(text) {
    const el = document.querySelector('.agent-inputbox textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.agent-composer .agent-btn.primary').click();
  },
  async mod(re) {
    const u = performance.getEntriesByType('resource').map((e) => e.name).find((n) => re.test(n));
    if (!u) throw new Error('找不到模块 ' + re);
    return import(u);
  },
  async univer() {
    if (window.__rv._u) return window.__rv._u;
    const api = window.__SHEETPI__.api;
    let IRenderManagerService, SheetSkeletonManagerService;
    try {
      IRenderManagerService = (await window.__rv.mod(/@univerjs_engine-render\.js/)).IRenderManagerService;
      for (const re of [/preset-sheets-core\.js/, /@univerjs_presets\.js/, /@univerjs_sheets\.js/]) {
        try { const m = await window.__rv.mod(re); if (m.SheetSkeletonManagerService) { SheetSkeletonManagerService = m.SheetSkeletonManagerService; break; } } catch (e) { /* 下一个 */ }
      }
      if (!IRenderManagerService || !SheetSkeletonManagerService) throw new Error('预打包块里没有需要的服务令牌');
    } catch (e) { throw new Error('取 Univer 服务令牌失败：' + String(e)); }
    const wb = api.getActiveWorkbook();
    const render = api._injector.get(IRenderManagerService).getRenderUnitById(wb.getId());
    window.__rv._u = { render, token: SheetSkeletonManagerService };
    return window.__rv._u;
  },
  /** 某单元格中心点的屏幕坐标。行高列宽和滚动量都取自 Univer 的渲染骨架与主视口；冻结的行列不随滚动移动 */
  async truth(row, col) {
    // 不用骨架的 getDistanceFromTopLeft（带冻结偏移，不是纯表格坐标）：按累计行高/列宽自己算。
    // 骨架的累计数组是“表内像素”，屏幕上要乘缩放；冻结区里的行列紧贴标题条，主区从冻结区右下方开始
    const { render, token } = await window.__rv.univer();
    const sheet = window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet();
    const sk = render.with(token).getCurrentSkeleton();
    const vp = render.scene.getViewport('viewMain');
    const cv = [...document.querySelectorAll('#univer-container canvas')].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 2).sort((a, b) => b.width * b.height - a.width * a.height)[0];
    const fz = sheet.getFrozenRowRange?.() || null, fc = sheet.getFrozenColumnRange?.() || null;
    const nf = fz && fz.endRow != null && fz.endRow >= 0 ? fz.endRow + 1 : 0;
    const nc = fc && fc.endColumn != null && fc.endColumn >= 0 ? fc.endColumn + 1 : 0;
    const z = Number(sk.scaleX ?? 1) || 1;
    const rowAcc = sk.rowHeightAccumulation ?? [], colAcc = sk.columnWidthAccumulation ?? [];
    const pre = (acc, i) => (i <= 0 ? 0 : Number(acc[i - 1]) || 0);
    const sy = Number(vp.viewportScrollY ?? vp.scrollY ?? 0), sx = Number(vp.viewportScrollX ?? vp.scrollX ?? 0);
    const rhw = Number(sk.rowHeaderWidth ?? 46), chh = Number(sk.columnHeaderHeight ?? 20);
    // 视口的 left/top/width/height 已经是屏幕像素；累计行高列宽和滚动量是表内像素，要乘缩放
    const x0 = col < nc ? rhw * z + pre(colAcc, col) * z : vp.left + (pre(colAcc, col) - (nc > 0 ? pre(colAcc, nc) : 0) - sx) * z;
    const y0 = row < nf ? chh * z + pre(rowAcc, row) * z : vp.top + (pre(rowAcc, row) - (nf > 0 ? pre(rowAcc, nf) : 0) - sy) * z;
    const w = (pre(colAcc, col + 1) - pre(colAcc, col)) * z, h = (pre(rowAcc, row + 1) - pre(rowAcc, row)) * z;
    return { x: cv.left + x0 + w / 2, y: cv.top + y0 + h / 2, w, h, nf, nc, sx, sy, z,
      box: { l: cv.left + vp.left, t: cv.top + vp.top, w: vp.width, h: vp.height } };
  },
  inView(p) { const b = p.box; return p.x > b.l + 2 && p.x < b.l + b.w - 2 && p.y > b.t + 2 && p.y < b.t + b.h - 2; },
  async blank() {
    for (const [rr, cc] of [[20, 1], [22, 3], [25, 2], [18, 0], [26, 5], [17, 12]]) {
      const p = await window.__rv.truth(rr, cc);
      if (window.__rv.inView(p) && !(await window.__SHEETPI__.companion.probe(p.x, p.y))) return p;
    }
    return null;
  },
  async calib(count) {
    const out = { n: 0, cells: 0, bad: [] };
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let i = 0; i < count * 60 && out.cells < count; i++) {
      const row = Math.floor(rnd() * 70), col = Math.floor(rnd() * 22);
      let p; try { p = await window.__rv.truth(row, col); } catch (e) { out.err = String(e); break; }
      if (p.w < 4 || p.h < 4 || !window.__rv.inView(p)) continue;
      out.cells++;
      // 单元格里取三个点：中心 + 两个内部的随机点
      for (const [dx, dy] of [[0, 0], [(rnd() - 0.5) * p.w * 0.7, (rnd() - 0.5) * p.h * 0.7], [(rnd() - 0.5) * p.w * 0.8, (rnd() - 0.5) * p.h * 0.8]]) {
        out.n++;
        const got = window.__SHEETPI__.companion.cellAt(p.x + dx, p.y + dy);
        if (!got || got.row !== row || got.col !== col) out.bad.push({ want: [row, col], got, x: Math.round(p.x + dx), y: Math.round(p.y + dy) });
      }
    }
    return out;
  },
  contrast() {
    const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const parse = (s) => { const m = (s || '').match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[\s,\/]+/).filter(Boolean).map(parseFloat); return { c: p.slice(0, 3), a: p[3] === undefined ? 1 : p[3] }; };
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const b = parse(getComputedStyle(e).backgroundColor); if (b && b.a > 0.9) return b.c; } return [255, 255, 255]; };
    const out = [];
    for (const el of document.querySelectorAll('.companion-strip, .companion-strip *')) {
      if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
      const cs = getComputedStyle(el), f = parse(cs.color), b = bgOf(el);
      if (!f) continue;
      const l1 = lum(f.c), l2 = lum(b);
      out.push({ text: el.textContent.trim().slice(0, 10), ratio: +((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2), size: cs.fontSize, color: cs.color, bg: `rgb(${b.join(',')})` });
    }
    return out;
  },
  layout() {
    const big = [...document.querySelectorAll('#univer-container canvas')].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 2).sort((a, b) => b.width * b.height - a.width * b.height)[0];
    const pick = (r) => r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] : null;
    return { canvas: pick(big), topbar: pick(document.querySelector('.topbar')?.getBoundingClientRect()), sidebar: pick(document.querySelector('.agent-sidebar')?.getBoundingClientRect()) };
  },
  /** 设置 → 智能 → “AI 伴随”分组里的某个控件（seg=分段按钮，check=复选框） */
  grp(kind, text) {
    const g = [...document.querySelectorAll('.settings-group')].find((x) => x.querySelector('.settings-group-title')?.textContent.trim() === 'AI 伴随');
    if (!g) return null;
    const el = (kind === 'seg' ? [...g.querySelectorAll('.seg-btn')] : [...g.querySelectorAll('.pref-check')]).find((e) => e.textContent.trim() === text);
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const t = el.tagName === 'LABEL' ? (el.querySelector('input') || el) : el;
    let b = t.getBoundingClientRect(); if (!b.width) b = el.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2, on: el.classList.contains('on'), checked: t.type === 'checkbox' ? t.checked : undefined };
  },
};
true
"""


class Rig:
    def __init__(self, send, ev):
        self.send, self.ev = send, ev
        self.ok = self.fail = 0
        self.lines = []

    def check(self, name, cond, detail=""):
        cond = bool(cond)
        if cond:
            self.ok += 1
        else:
            self.fail += 1
        self.lines.append(("ok: " if cond else "FAIL: ") + name + ("" if cond else f"  ← {str(detail)[:700]}"))
        print(self.lines[-1], flush=True)
        return cond

    def j(self, body):
        """在页面里执行一段代码并取值。带着 harness 的预置变量（S / api / load / sleep / C …）；
        主体可以是表达式，也可以是语句序列（取最后一个语句的值）。"""
        return self.ev("(async () => {\n" + PRELUDE + "\nreturn await eval(" + json.dumps(body) + ");\n})()")

    def mv(self, x, y):
        self.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": float(x), "y": float(y)})

    def park(self, pt):
        """从 11px 外移到目标点，让这次停留从头计时。"""
        self.mv(pt["x"] - 8, pt["y"] + 8)
        time.sleep(0.05)
        self.mv(pt["x"], pt["y"])

    def click(self, pt):
        for t in ("mousePressed", "mouseReleased"):
            self.send("Input.dispatchMouseEvent", {"type": t, "x": float(pt["x"]), "y": float(pt["y"]), "button": "left", "clickCount": 1})

    def strip(self):
        return self.j("window.__rv.strip()")

    def reload(self):
        """刷新页面。有未保存的文档时浏览器会弹“离开”确认，连 Page.navigate 都会卡住：
        全程用短超时，任何一步卡住都先试着接受对话框再继续。"""
        sess = self.send.__self__
        old = sess.ws.gettimeout()
        try:
            sess.ws.settimeout(4)
            for method, params in (("Page.enable", {}), ("Page.navigate", {"url": URL})):
                try:
                    self.send(method, params)
                except Exception:
                    pass
            deadline = time.time() + 70
            while time.time() < deadline:
                try:
                    if self.ev("typeof window.__SHEETPI__ === 'object' && !!window.__SHEETPI__.api"):
                        time.sleep(1.5)
                        return True
                except Exception:
                    try:
                        self.send("Page.handleJavaScriptDialog", {"accept": True})
                    except Exception:
                        pass
                time.sleep(0.5)
            return False
        finally:
            sess.ws.settimeout(old)

    def reset(self):
        self.j("window.__SHEETPI__.companion.reset(); true")

    def shot(self, name):
        import base64
        path = PROJ / "audit-tools" / "evidence" / "screenshots" / "companion"
        path.mkdir(parents=True, exist_ok=True)
        (path / f"{name}.png").write_bytes(base64.b64decode(self.send("Page.captureScreenshot", {"format": "png"})["data"]))

    def close_settings(self):
        c = self.j("window.__rv.ctl('.settings-head .settings-close')")
        if c:
            self.click(c)
        time.sleep(0.7)

    def open_ai_settings(self):
        if not self.j("!!document.querySelector('.settings-head .settings-close')"):
            self.click(self.j("window.__rv.ctl('button.settings-gear')"))
            time.sleep(0.8)
        self.j("[...document.querySelectorAll('.settings-tab')].find((b) => b.textContent.trim() === '智能')?.click(); true")
        time.sleep(0.5)

    def theme(self, label):
        self.click(self.j("window.__rv.ctl('button.settings-gear')"))
        time.sleep(0.7)
        self.j("[...document.querySelectorAll('.settings-tab')].find((b) => b.textContent.trim() === '外观')?.click(); true")
        time.sleep(0.4)
        self.j(f"[...document.querySelectorAll('.theme-opt')].find((b) => b.textContent.includes({json.dumps(label)}))?.click(); true")
        time.sleep(0.5)
        self.close_settings()


def chart_point(r):
    """当前文档里图表的中心点（侧栏打开时图表不能被侧栏盖住）。"""
    p = r.j("window.__rv.ctl('.chart-box[data-chart-id]')")
    return p


def blank_point(r):
    return r.j("(async () => window.__rv.blank())()")


# ---------------------------------------------------------------- 步骤

@step("准备")
def s_prepare(r):
    r.j(HELPERS)
    # 记录 CompanionLayer 发起的 300ms 定时器（页面 iframe 轮询）：没有打开页面时应该是 0 个
    r.j("""(() => { window.__rv.t300 = 0; const orig = window.setTimeout;
      window.setTimeout = function (fn, delay, ...rest) {
        if (delay === 300) { try { if (String(new Error().stack).includes('Companion')) window.__rv.t300++; } catch (e) { /* ignore */ } }
        return orig.call(this, fn, delay, ...rest); };
      return true; })()""")
    r.j("window.__rv.mock('ok'); true")
    prefs = r.j("JSON.parse(localStorage.getItem('sheetpi.ai.prefs.v1') || '{}').companion ?? null")
    r.check("全新环境：AI 伴随用的是默认值（停留 2 秒、六个对象全开、告诉 AI）",
            prefs == {"trigger": "2s", "objects": {"chart": True, "image": True, "page": True, "range": True, "header": True, "button": True}, "tellAi": True}, prefs)
    box = r.j(r"""(async () => {
      const cells = {}; const put = (rr, c, v) => { (cells[rr] ||= {})[c] = C(v); };
      ['区域', '一月', '二月', '三月'].forEach((h, c) => put(0, c, h));
      for (let rr = 1; rr <= 12; rr++) { put(rr, 0, '区域' + rr); put(rr, 1, rr * 11); put(rr, 2, rr * 7 + 3); put(rr, 3, rr * 5); }
      put(20, 12, '孤立值');
      await load(cells, '伴随审核.xlsx');
      await S.runTask('chart-create', { range: 'A1:D13', kind: 'bar', title: '销售趋势', valueCols: [1] });
      await sleep(900);
      const b = document.querySelector('.chart-box[data-chart-id]')?.getBoundingClientRect();
      return b ? { l: b.left, t: b.top, r: b.right, b: b.bottom, vw: innerWidth, vh: innerHeight } : null;
    })()""")
    r.check("样例文档已加载、图表已创建", box is not None, box)
    r.check("图表在窗口内，且打开侧栏后也不会被侧栏盖住", box and box["l"] > 0 and box["r"] < box["vw"] - 400 and box["b"] < box["vh"], box)
    r.check("调试钩子 __SHEETPI__.companion 存在", r.j("typeof window.__SHEETPI__.companion?.state === 'function' && typeof window.__SHEETPI__.companion?.cellAt === 'function'"))
    r.check("默认设置下初始没有浮条", r.strip() is None)
    r.j("window.__rv.t300 = 0; true")
    time.sleep(1.6)
    r.check("没有打开页面时，伴随组件没有常驻的 300ms 定时器", r.j("window.__rv.t300") == 0, r.j("window.__rv.t300"))


@step("图表")
def s_chart(r):
    p = chart_point(r)
    r.reset()
    r.park(p)
    time.sleep(1.2)
    r.check("停留 1.2 秒：浮条还没出现", r.strip() is None, r.strip())
    time.sleep(1.5)
    s = r.strip()
    r.check("停留 2.7 秒：浮条出现，识别为图表", bool(s) and s["kind"] == "chart", s)
    r.check("图表的三个建议文案正确", bool(s) and s["chips"] == ["解读这张图", "改标题或样式", "加入对话"], s and s["chips"])
    r.check("浮条在指针右下方、没有出窗口", bool(s) and s["l"] > p["x"] and s["t"] > p["y"] and s["l"] + s["w"] < 1800 and s["t"] + s["h"] < 1000, (s, p))
    r.shot("图表_浅色")
    blank = blank_point(r)
    r.mv(blank["x"], blank["y"])
    time.sleep(0.45)
    r.check("鼠标移开：浮条消失", r.strip() is None, r.strip())
    keys = r.j("JSON.stringify(window.__SHEETPI__.companion.cooldown())")
    r.check("显示过的图表进入了冷却", any(k.startswith("chart:") for k in json.loads(keys)), keys)
    r.park(p)
    time.sleep(3.3)
    r.check("冷却期内同一张图表不再出现", r.strip() is None, r.strip())
    r.check("冷却期内环境里仍记得停留位置（指针离开后保留）", "销售趋势" in (r.j("window.__SHEETPI__.companion.focus()") or ""), r.j("window.__SHEETPI__.companion.focus()"))


@step("指针移到浮条上")
def s_strip_hover(r):
    p = r.j("(() => { const b = document.querySelector('.chart-box[data-chart-id]').getBoundingClientRect(); return { x: b.right - 5, y: b.bottom - 5 }; })()")
    r.reset()
    r.park(p)
    time.sleep(2.7)
    s = r.strip()
    if not r.check("停在图表右下角内侧：浮条出现", bool(s), s):
        return
    r.mv(s["x"], s["y"])
    time.sleep(0.6)
    r.check("指针移到浮条上：保持显示", r.strip() is not None)
    s2 = r.strip()
    r.mv(p["x"] - 8, p["y"] + 8)       # 图表外面（左下方向），离浮条有一段距离
    time.sleep(0.5)
    r.check("指针离开浮条：消失", r.strip() is None, s2 and s2["text"])
    r.reset()
    r.park(p)
    time.sleep(2.7)
    s = r.strip()
    r.mv(p["x"] - 6, p["y"] + 6)       # 刚离开图表 3px
    time.sleep(0.08)
    if s:
        r.mv(s["x"], s["y"])           # 200ms 宽限期内进入浮条
        time.sleep(0.5)
    r.check("从图表滑向浮条的途中经过表格：浮条不会中途消失", r.strip() is not None)
    b = blank_point(r)
    r.mv(b["x"], b["y"])
    time.sleep(0.4)


@step("解读这张图")
def s_explain(r):
    p = chart_point(r)
    r.reset()
    r.j("window.__rv.reqReset(); true")
    r.park(p)
    time.sleep(2.7)
    chip = r.j("window.__rv.chip('解读这张图')")
    if not r.check("浮条上有“解读这张图”", chip is not None, r.strip()):
        return
    r.click(chip)
    time.sleep(1.6)
    n = r.j("window.__rv.reqs.length")
    r.check("点“解读这张图”：恰好发出 1 次模型请求", n == 1, n)
    txt = r.j("window.__rv.lastUser()")
    r.check("发出的消息带图表引用，且环境里有停留位置", "@销售趋势" in txt and "鼠标最近停留=" in txt, txt[-300:])
    r.check("侧栏自动打开", r.j("!!document.querySelector('.agent-sidebar')"))
    r.check("点完浮条关闭", r.strip() is None)
    r.check("假模型的回复出现在对话里", r.j("[...document.querySelectorAll('.agent-msg')].some((m) => m.textContent.includes('（假模型）好的'))"))
    r.shot("点了解读这张图之后")


@step("加入对话")
def s_add(r):
    p = chart_point(r)
    r.reset()
    r.j("window.__rv.reqReset(); true")
    r.park(p)
    time.sleep(2.7)
    chip = r.j("window.__rv.chip('加入对话')")
    if not r.check("浮条上有“加入对话”", chip is not None, r.strip()):
        return
    r.click(chip)
    time.sleep(0.8)
    val = r.j("document.querySelector('.agent-inputbox textarea')?.value ?? null")
    r.check("“加入对话”：引用进了输入框", val and "销售趋势" in val, val)
    r.check("“加入对话”不发请求", r.j("window.__rv.reqs.length") == 0, r.j("window.__rv.reqs.length"))
    r.j("(() => { const el = document.querySelector('.agent-inputbox textarea'); el.focus(); return true; })()")
    r.send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
    r.j("window.__rv.say(''); true")
    time.sleep(0.3)


@step("不再提示")
def s_mute(r):
    p = chart_point(r)
    r.reset()
    r.park(p)
    time.sleep(2.7)
    m = r.j("window.__rv.ctl('.companion-strip .companion-mute')")
    if not r.check("浮条上有“不再提示”", m is not None, r.strip()):
        return
    r.click(m)
    time.sleep(0.5)
    r.check("点“不再提示”：浮条关闭", r.strip() is None)
    r.park(p)
    time.sleep(3.3)
    r.check("“不再提示”之后，同一张图表不再出现", r.strip() is None, r.strip())
    keys = json.loads(r.j("JSON.stringify(window.__SHEETPI__.companion.cooldown())"))
    r.check("静音记录在钩子里可查", any(k.startswith("chart:") for k in keys), keys)
    r.reset()
    r.park(p)
    time.sleep(2.7)
    x = r.j("window.__rv.ctl('.companion-strip .companion-close')")
    if r.check("浮条右上角有关闭按钮", x is not None, r.strip()):
        r.click(x)
        time.sleep(0.4)
        r.check("点关闭：浮条消失", r.strip() is None)


@step("数据区域与表头")
def s_range(r):
    p = r.j("(async () => window.__rv.truth(2, 1))()")
    r.reset()
    r.park(p)
    time.sleep(2.7)
    s = r.strip()
    r.check("停在数据单元格上：识别为数据区域", bool(s) and s["kind"] == "range", s)
    r.check("数据区域的四个建议文案正确", bool(s) and s["chips"] == ["总结这块数据", "生成图表", "查找异常", "加入对话"], s and s["chips"])
    t = r.j(f"window.__SHEETPI__.companion.probe({p['x']}, {p['y']})")
    r.check("数据块推断为 A1:D13", t and t["label"] == "Sheet1!A1:D13", t)
    r.shot("数据区域_浅色")
    r.j("window.__rv.reqReset(); true")
    chip = r.j("window.__rv.chip('总结这块数据')")
    if r.check("浮条上有“总结这块数据”", chip is not None, s and s["chips"]):
        r.click(chip)
        time.sleep(1.5)
        txt = r.j("window.__rv.lastUser()")
        r.check("点“总结这块数据”：1 次请求，带 #Sheet1!A1:D13", r.j("window.__rv.reqs.length") == 1 and "#Sheet1!A1:D13" in txt, txt[-300:])
    ph = r.j("(async () => window.__rv.truth(0, 2))()")
    r.reset()
    r.park(ph)
    time.sleep(2.7)
    s = r.strip()
    r.check("停在第一行的表头单元格上：识别为表头", bool(s) and s["kind"] == "header", s)
    r.check("表头的两个建议文案正确", bool(s) and s["chips"] == ["换个样式", "加入对话"], s and s["chips"])
    r.j("window.__rv.reqReset(); true")
    chip = r.j("window.__rv.chip('换个样式')")
    if r.check("浮条上有“换个样式”", chip is not None):
        r.click(chip)
        time.sleep(1.5)
        txt = r.j("window.__rv.lastUser()")
        r.check("点“换个样式”：1 次请求，带 #Sheet1!A1:D1", r.j("window.__rv.reqs.length") == 1 and "#Sheet1!A1:D1" in txt, txt[-300:])
    b = blank_point(r)
    r.reset()
    r.park(b)
    time.sleep(3.3)
    r.check("停在空白单元格上：不出现", r.strip() is None, r.strip())
    ps = r.j("(async () => window.__rv.truth(20, 12))()")
    r.reset()
    r.park(ps)
    time.sleep(2.7)
    s = r.strip()
    r.check("停在孤立的单个单元格上：解释这个单元格 / 加入对话", bool(s) and s["chips"] == ["解释这个单元格", "加入对话"], s)
    r.check("孤立单元格在视口内", r.j("(async () => window.__rv.inView(await window.__rv.truth(20, 12)))()"))


def yardstick_check(r, cells, tag=""):
    """先证明“标准答案”本身可信：在算出来的坐标上真实点击一次，选中的单元格应当就是它。"""
    for row, col in cells:
        p = r.j(f"window.__rv.truth({row}, {col})")
        under = r.j(f"(() => {{ const e = document.elementFromPoint({p['x']}, {p['y']}); return e ? e.tagName + '.' + String(e.className).slice(0, 40) : null; }})()")
        r.click(p)
        time.sleep(0.25)
        got = r.j("(() => { const a = S.api.getActiveWorkbook().getActiveSheet().getSelection()?.getActiveRange?.(); return a ? [a.getRow(), a.getColumn()] : null; })()")
        r.check(f"量具自检{tag}：算出第 {row + 1} 行第 {col + 1} 列的中心，点下去选中的就是它", got == [row, col], {"got": got, "under": under, "point": [round(p["x"]), round(p["y"])]})


@step("量具自检")
def s_yardstick(r):
    yardstick_check(r, [(0, 0), (2, 3), (5, 1), (12, 0), (20, 12)])


@step("命中校准")
def s_calib(r):
    r.j(r"""(async () => {
      const sh = S.api.getActiveWorkbook().getActiveSheet();
      for (let c = 0; c < 22; c++) sh.setColumnWidth(c, 64 + (c * 37) % 90);
      for (let rr = 0; rr < 70; rr++) sh.setRowHeight(rr, 16 + (rr * 13) % 22);
      sh.scrollToCell(7, 3, 0);
      await sleep(900);
      const v = S.vp();
      return { main: v.main, colWidth: sh.getColumnWidth(0), rowHeight: sh.getRowHeight(0) };
    })()""")
    out = r.j("(async () => window.__rv.calib(30))()")
    r.check(f"改过行高列宽并滚动后：{out['n']} 个点全部命中", out["n"] >= 60 and not out["bad"], {k: out[k] for k in ("n", "bad", "err") if k in out})
    r.j(r"""(async () => {
      const sh = S.api.getActiveWorkbook().getActiveSheet();
      sh.hideRows?.([30, 31, 32]); sh.hideColumns?.([8, 9]);
      await sleep(900);
      return { hiddenRows: sh.getHiddenRows?.(), hiddenCols: sh.getHiddenColumns?.() };
    })()""")
    out = r.j("(async () => window.__rv.calib(30))()")
    r.check(f"隐藏了行和列之后：{out['n']} 个点全部命中", out["n"] >= 60 and not out["bad"], {k: out[k] for k in ("n", "bad", "err") if k in out})
    fr = r.j(r"""(async () => {
      const sh = S.api.getActiveWorkbook().getActiveSheet();
      sh.setFrozenRows?.(3); sh.setFrozenColumns?.(2);
      await sleep(900);
      return { rows: sh.getFrozenRowRange?.(), cols: sh.getFrozenColumnRange?.() };
    })()""")
    frozen = bool(fr and fr["rows"] and fr["cols"] and fr["rows"].get("endRow") is not None and fr["cols"].get("endColumn") is not None)
    if r.check("冻结设置成功（冻结 3 行 2 列）", frozen, fr):
        out = r.j("(async () => window.__rv.calib(30))()")
        r.check(f"冻结之后：{out['n']} 个点全部命中（含冻结区内的点）", out["n"] >= 60 and not out["bad"], {k: out[k] for k in ("n", "bad", "err") if k in out})
        # 冻结区内的点单独看
        out2 = r.j("(async () => { const pts = []; for (let rr = 0; rr < 3; rr++) for (let c = 0; c < 2; c++) { const p = await window.__rv.truth(rr, c); const got = S.api && window.__SHEETPI__.companion.cellAt(p.x, p.y); pts.push({ want: [rr, c], got }); } return pts; })()")
        r.check("冻结区内的 6 个单元格都命中", all(p["got"] and p["got"]["row"] == p["want"][0] and p["got"]["col"] == p["want"][1] for p in out2), out2)
    # 缩放不是 100% 时（底栏的缩放滑块）：先用量具自检确认标准答案在缩放下也可信，再比命中结果
    for pct, ratio in ((150, 1.5), (75, 0.75)):
        w0 = r.j(f"(async () => {{ await S.runTask('view', {{ action: 'zoom', ratio: {ratio} }}); await sleep(900); return {{ w: (await window.__rv.truth(0, 0)).w, base: S.api.getActiveWorkbook().getActiveSheet().getColumnWidth(0) }}; }})()")
        zoomed = r.check(f"缩放设为 {pct}%", isinstance(w0, dict) and abs(w0.get("w", 0) - w0.get("base", 0) * ratio) < 3, w0)
        if not zoomed:
            continue
        yardstick_check(r, [(0, 0), (6, 2), (15, 5)], f"（{pct}%）")
        out = r.j("(async () => window.__rv.calib(30))()")
        r.check(f"缩放 {pct}%：{out['n']} 个点全部命中", out["n"] >= 60 and not out["bad"], {k: out[k] for k in ("n", "bad", "err") if k in out})
    r.j(r"""(async () => {
      const sh = S.api.getActiveWorkbook().getActiveSheet();
      sh.setFrozenRows?.(0); sh.setFrozenColumns?.(0);
      await S.runTask('view', { action: 'zoom', ratio: 1 });
      sh.showRows?.([30, 31, 32]); sh.showColumns?.([8, 9]);
      sh.scrollToCell(0, 0, 0);
      for (let c = 0; c < 22; c++) sh.setColumnWidth(c, 88);
      for (let rr = 0; rr < 70; rr++) sh.setRowHeight(rr, 20);
      await sleep(900);
      return true;
    })()""")


@step("功能按钮")
def s_button(r):
    cands = r.j(r"""(() => [...[...document.querySelectorAll('button[title]')].filter((b) => b.getBoundingClientRect().top < 130 && b.getBoundingClientRect().height < 60)]
      .filter((b) => { const r = b.getBoundingClientRect(); return r.width >= 20 && r.height >= 20 && r.left >= 0 && r.right < innerWidth - 400 && r.top >= 0; })
      .slice(0, 12).map((b) => { const r = b.getBoundingClientRect(); return { title: b.title, help: b.dataset.helpId || '', x: r.left + r.width / 2, y: r.top + r.height / 2 }; }))()""")
    r.check("找到了可测的工具栏按钮", bool(cands), cands and len(cands))
    intro = None
    for c in cands:
        r.reset()
        r.park(c)
        time.sleep(2.7)
        s = r.strip()
        if s and s["kind"] == "button" and "介绍这个功能" in s["chips"]:
            intro = (c, s)
            break
        if s:
            r.check(f"按钮“{c['title']}”：建议是 帮我做这一步 / 加入对话", s["chips"] == ["帮我做这一步", "加入对话"], s["chips"])
            b = blank_point(r)
            r.mv(b["x"], b["y"])
            time.sleep(0.4)
    if not r.check("有按钮能给“介绍这个功能”", intro is not None, [(c["title"]) for c in cands]):
        return
    c, s = intro
    r.check(f"按钮“{c['title']}”的三个建议文案正确", s["chips"] == ["介绍这个功能", "帮我做这一步", "加入对话"], s["chips"])
    r.shot("功能按钮_浅色")
    r.j("window.__rv.reqReset(); true")
    chip = r.j("window.__rv.chip('介绍这个功能')")
    r.click(chip)
    time.sleep(0.6)
    s2 = r.strip()
    r.check("点“介绍这个功能”：就地展开帮助文字", s2 and s2["expanded"] and len(s2["text"]) > len(s["text"]) + 20, s2 and s2["text"][:120])
    r.check("“介绍这个功能”不调用模型", r.j("window.__rv.reqs.length") == 0, r.j("window.__rv.reqs.length"))
    r.shot("介绍这个功能_展开")
    r.send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
    r.send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
    time.sleep(0.4)
    r.check("按 Esc：浮条消失", r.strip() is None)
    r.reset()
    r.park(c)
    time.sleep(2.7)
    chip = r.j("window.__rv.chip('帮我做这一步')")
    if r.check("浮条上有“帮我做这一步”", chip is not None, r.strip()):
        r.j("window.__rv.reqReset(); true")
        r.click(chip)
        time.sleep(1.5)
        txt = r.j("window.__rv.lastUser()")
        r.check("点“帮我做这一步”：1 次请求，话里带着按钮名", r.j("window.__rv.reqs.length") == 1 and c["title"] in txt, txt[:200])
    # 侧栏开着会盖住右上角的帮助按钮，先关掉
    r.j("""(() => { const b = document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]'); if (b) b.click(); return true; })()""")
    time.sleep(0.6)
    hb = r.j("window.__rv.ctl('button.help-btn')")
    r.click(hb)
    time.sleep(0.8)
    # 点帮助按钮打开的是帮助中心；帮助模式要从帮助中心里进入
    enter = r.j("""(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '进入帮助模式'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()""")
    if enter:
        r.click(enter)
    time.sleep(0.8)
    helping = r.j("!!document.querySelector('.help-mode-bar')")
    p = chart_point(r)
    r.reset()
    r.park(p)
    time.sleep(3.3)
    r.check("帮助模式开着时：不出现", helping and r.strip() is None, {"helpMode": helping, "strip": r.strip()})
    r.send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
    r.send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
    time.sleep(0.4)
    r.check("（测试收尾）帮助模式已退出", not r.j("!!document.querySelector('.help-mode-bar')"))


@step("AI 忙时不打扰")
def s_busy(r):
    # 上一步为了点帮助按钮关掉了侧栏；这里要通过侧栏发消息，先打开
    if not r.j("!!document.querySelector('.agent-sidebar')"):
        r.j("""(() => { const b = document.querySelector('button[aria-label="打开智能侧边栏"]'); if (b) b.click(); return true; })()""")
        time.sleep(0.8)
    r.j("window.__rv.mock('hang'); window.__rv.reqReset(); true")
    r.j("window.__rv.say('你好'); true")
    time.sleep(1.0)
    busy = r.j("!!document.querySelector('.agent-msg.status')")
    p = chart_point(r)
    r.reset()
    r.park(p)
    time.sleep(3.3)
    r.check("AI 正在工作时：不出现", busy and r.strip() is None, {"busy": busy, "strip": r.strip()})
    r.j("window.__rv._resolve && window.__rv._resolve({ choices: [{ message: { role: 'assistant', content: '好' } }] }); true")
    time.sleep(1.2)
    r.j("window.__rv.mock('ok'); true")
    # 弹窗打开时
    r.open_ai_settings()
    r.mv(300, 500)
    time.sleep(3.0)
    r.check("设置弹窗打开时：不出现", r.strip() is None, r.strip())
    r.close_settings()


@step("图片")
def s_image(r):
    made = r.j(r"""(async () => {
      const snap = mk({}, '带图片.xlsx');
      snap.__images = [{ sheetId: 's1', anchor: { col: 1, row: 3, width: 260, height: 160 }, base64: '%s', extension: 'png' }];
      await S.loadSnapshot(snap, '带图片.xlsx', null);
      await sleep(1000);
      return !!document.querySelector('.sheet-image');
    })()""" % PNG_1X1)
    if not r.check("带图片的文档已加载", made):
        return
    p = r.j("window.__rv.ctl('.sheet-image')")
    r.reset()
    r.park(p)
    time.sleep(2.7)
    s = r.strip()
    r.check("停在工作表里的图片上：识别为图片", bool(s) and s["kind"] == "image", s)
    r.check("图片的两个建议文案正确", bool(s) and s["chips"] == ["解读这张图片", "加入对话"], s and s["chips"])
    r.j("window.__rv.reqReset(); true")
    chip = r.j("window.__rv.chip('解读这张图片')")
    if r.check("浮条上有“解读这张图片”", chip is not None, s and s["chips"]):
        r.click(chip)
        time.sleep(1.8)
        diag = r.j("(() => { const ms = (window.__rv.reqs[0]?.messages ?? []); const full = JSON.stringify(ms); const texts = ms.filter((m) => m.role === 'user').map((m) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\\n'); return { n: window.__rv.reqs.length, hasImageUrl: full.includes('image_url'), imageParts: (full.match(/image_url/g) || []).length, hasText: texts.includes('解读这张图片') }; })()")
        r.check("点“解读这张图片”：1 次请求，消息里带了图（image_url）", diag["n"] == 1 and diag["hasImageUrl"] and diag["hasText"], diag)


@step("页面")
def s_page(r):
    made = r.j(r"""(async () => {
      const p = await S.runTask('page-create', { title: '数据说明', html: '<!doctype html><html><body style="margin:0;font-family:sans-serif"><h1>说明</h1><p>这是一个示例页面。</p></body></html>' });
      await S.runTask('page-open', { id: p.id });
      await sleep(1200);
      const tab = [...document.querySelectorAll('.page-tab')].find((b) => b.textContent.includes('数据说明'));
      return { id: p.id, tab: !!tab, frame: !!document.querySelector('.page-overlay iframe'), tabs: [...document.querySelectorAll('.page-tab')].map((b) => ({ t: b.textContent.trim(), id: b.dataset.pageId ?? null })) };
    })()""")
    r.check("页面已创建并打开", made and made["tab"] and made["frame"], made)
    r.check("页面标签带有 data-page-id", made and any(t["t"].startswith("数据说明") and made["id"] in (t["id"] or "") for t in made["tabs"]), made and made["tabs"])
    sel = f'.page-tab[data-page-id="{made["id"]}"]' if made else ".page-tab"
    p = r.j(f"window.__rv.ctl({json.dumps(sel)})")
    r.reset()
    r.park(p)
    time.sleep(2.7)
    s = r.strip()
    r.check("停在页面标签上：识别为页面", bool(s) and s["kind"] == "page", s)
    r.check("页面的三个建议文案正确", bool(s) and s["chips"] == ["总结这个页面", "修改页面", "加入对话"], s and s["chips"])
    f = r.j("window.__rv.ctl('.page-overlay iframe')")
    r.reset()
    r.park(f)
    time.sleep(3.0)
    s = r.strip()
    r.check("停在页面正文上（iframe 里收不到鼠标事件）：也能出现", bool(s) and s["kind"] == "page", s)
    r.shot("页面正文_浅色")
    chip = r.j("window.__rv.chip('加入对话')")
    if r.check("页面浮条上有“加入对话”", chip is not None, s and s["chips"]):
        r.j("window.__rv.reqReset(); true")
        r.click(chip)
        time.sleep(0.8)
        val = r.j("document.querySelector('.agent-inputbox textarea')?.value ?? null")
        r.check("页面的“加入对话”：引用进了输入框、不发请求", val and "数据说明" in val and r.j("window.__rv.reqs.length") == 0, val)
    r.j("window.__rv.t300 = 0; true")
    time.sleep(1.0)
    r.check("页面打开期间，轮询在跑（约 300ms 一次）", r.j("window.__rv.t300") >= 2, r.j("window.__rv.t300"))
    b = r.j("window.__rv.ctl('.page-tab')")
    r.click(b)
    time.sleep(0.8)
    r.check("（测试收尾）已返回表格", not r.j("!!document.querySelector('.page-overlay')"))
    r.j("window.__rv.t300 = 0; true")
    time.sleep(1.3)
    r.check("关闭页面后，轮询随之停止", r.j("window.__rv.t300") == 0, r.j("window.__rv.t300"))


@step("设置")
def s_settings(r):
    p = chart_point(r)

    def set_(kind, text):
        r.open_ai_settings()
        c = r.j(f"window.__rv.grp('{kind}', {json.dumps(text)})")
        if not r.check(f"设置里有“AI 伴随 › {text}”", c is not None, r.j("[...document.querySelectorAll('.settings-group-title')].map((e) => e.textContent.trim()).join(' | ')")):
            r.close_settings()
            return False
        r.click(c)
        time.sleep(0.4)
        r.close_settings()
        return True

    r.open_ai_settings()
    lab = r.j("(() => { const g = [...document.querySelectorAll('.settings-group')].find((x) => x.querySelector('.settings-group-title')?.textContent.trim() === 'AI 伴随'); if (!g) return null; g.scrollIntoView({ block: 'center' }); const r = g.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: g.textContent.replace(/\\s+/g, ' ').trim() }; })()")
    r.shot("设置_AI伴随_浅色")
    if r.check("设置页有“AI 伴随”分组，默认选中“停留 2 秒”", lab is not None and "停留 2 秒" in lab["text"], lab and lab["text"][:200]):
        on = r.j("(() => { const g = [...document.querySelectorAll('.settings-group')].find((x) => x.querySelector('.settings-group-title')?.textContent.trim() === 'AI 伴随'); return [...g.querySelectorAll('.seg-btn.on')].map((b) => b.textContent.trim()); })()")
        r.check("默认选中的是“停留 2 秒”", on == ["停留 2 秒"], on)
    else:
        r.close_settings()
    r.close_settings()

    def stored():
        return r.j("JSON.parse(localStorage.getItem('sheetpi.ai.prefs.v1') || '{}').companion ?? null")

    if set_("seg", "关"):
        r.reset()
        r.park(p)
        time.sleep(3.3)
        r.check("触发时机选“关”：不出现", r.strip() is None, r.strip())
    if set_("seg", "立即"):
        r.reset()
        r.park(p)
        time.sleep(0.7)
        r.check("触发时机选“立即”：0.7 秒内出现", r.strip() is not None, r.strip())
    if set_("seg", "停留 5 秒"):
        r.reset()
        r.park(p)
        time.sleep(4.3)
        r.check("选“停留 5 秒”：4.3 秒时不出现", r.strip() is None, r.strip())
        time.sleep(1.7)
        r.check("选“停留 5 秒”：6 秒时出现", r.strip() is not None, r.strip())
    if set_("seg", "停留 2 秒"):
        r.check("设置已写入本地存档", (stored() or {}).get("trigger") == "2s", stored())
        if set_("check", "图表"):
            r.reset()
            r.park(p)
            time.sleep(3.3)
            r.check("取消勾选“图表”后：图表上不出现", r.strip() is None, r.strip())
            q = r.j("(async () => window.__rv.truth(2, 1))()")
            r.reset()
            r.park(q)
            time.sleep(2.7)
            r.check("取消勾选“图表”后：数据区域照常出现", bool(r.strip()) and r.strip()["kind"] == "range", r.strip())
            set_("check", "图表")
        if set_("check", "把停留位置告诉 AI"):
            r.check("隐私开关已关", (stored() or {}).get("tellAi") is False, stored())
            r.reset()
            r.j("window.__rv.reqReset(); true")
            r.park(p)
            time.sleep(2.7)
            chip = r.j("window.__rv.chip('解读这张图')")
            if chip:
                r.click(chip)
                time.sleep(1.6)
                txt = r.j("window.__rv.lastUser()")
                r.check("关掉“把停留位置告诉 AI”：环境里不再有停留位置，但点出来的引用还在", "鼠标最近停留=" not in txt and "@销售趋势" in txt, txt[-300:])
                gc = r.j("(async () => JSON.stringify(await window.__SHEETPI__.agentRun('get_context', {})))()")
                r.check("get_context 里也没有停留位置", "鼠标最近停留" not in gc and '"focus":null' in gc.replace(" ", ""), gc[:300])
            else:
                r.check("（前置）浮条出现", False, r.strip())
            set_("check", "把停留位置告诉 AI")
    r.open_ai_settings()
    r.theme("深色")
    r.open_ai_settings()
    lab = r.j("(() => { const g = [...document.querySelectorAll('.settings-group')].find((x) => x.querySelector('.settings-group-title')?.textContent.trim() === 'AI 伴随'); if (!g) return null; g.scrollIntoView({ block: 'center' }); return true; })()")
    r.shot("设置_AI伴随_深色")
    r.close_settings()
    r.j("window.__rv.mock('ok'); true")


@step("对比度与布局")
def s_visual(r):
    p = chart_point(r)
    base = r.j("window.__rv.layout()")
    for theme in ("浅色", "深色", "春", "夏", "秋", "冬"):
        r.theme(theme)
        r.reset()
        r.park(p)
        time.sleep(2.7)
        s = r.strip()
        if not r.check(f"{theme}主题：浮条出现", bool(s), s):
            continue
        cs = r.j("window.__rv.contrast()")
        worst = min((c["ratio"] for c in cs), default=0)
        r.check(f"{theme}主题：浮条文字对比度都 ≥ 4.5（最低 {worst}）", cs and worst >= 4.5, cs)
        r.check(f"{theme}主题：字号不小于 12px", all(float(c["size"].replace("px", "")) >= 12 for c in cs), [c["size"] for c in cs])
        now = r.j("window.__rv.layout()")
        r.check(f"{theme}主题：浮条没有挤动任何现有布局", now == base, {"base": base, "now": now})
        if theme in ("浅色", "深色"):
            r.shot(f"浮条_{theme}")
    r.theme("浅色")


@step("触控不触发")
def s_touch(r):
    p = chart_point(r)
    r.reset()
    r.send("Emulation.setTouchEmulationEnabled", {"enabled": True})
    r.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": p["x"] + 30, "y": p["y"] + 30}]})
    time.sleep(3.2)
    r.check("手指按在图表上：不出现浮条", r.strip() is None, r.strip())
    r.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    r.send("Emulation.setTouchEmulationEnabled", {"enabled": False})
    b = blank_point(r)
    r.mv(b["x"], b["y"])


@step("刷新后设置保持")
def s_persist(r):
    r.j("window.__rv.reqReset(); true")
    r.check("页面刷新完成", r.reload())
    r.j(HELPERS)
    c = r.j("JSON.parse(localStorage.getItem('sheetpi.ai.prefs.v1') || '{}').companion ?? null")
    r.check("刷新后设置还在（停留 2 秒、图表开、告诉 AI 开）", c and c.get("trigger") == "2s" and c.get("objects", {}).get("chart") is True and c.get("tellAi") is True, c)


# 执行顺序：带图表的文档是活动文档时先做完依赖它的步骤；“图片”会新开一个文档并切过去
ORDER = ["准备", "图表", "指针移到浮条上", "解读这张图", "加入对话", "不再提示", "数据区域与表头", "量具自检", "命中校准", "功能按钮",
         "AI 忙时不打扰", "设置", "对比度与布局", "触控不触发", "图片", "页面", "刷新后设置保持"]


def main():
    only = sys.argv[1:]
    OUT.mkdir(parents=True, exist_ok=True)
    chrome, sess = launch_chrome(prefix="companion-review", window_size="1800,1000")
    r = Rig(sess.send, sess.ev)
    t0 = time.time()
    try:
        if not sess.open_app():
            print("页面未就绪：确认 dev server 在运行（http://localhost:5188/）")
            sys.exit(2)
        missing = [n for n in ORDER if n not in STEPS]
        if missing:
            raise SystemExit(f"ORDER 里有未定义的步骤：{missing}")
        for name in ORDER:
            if only and name not in only:
                continue
            print(f"\n### {name}", flush=True)
            try:
                STEPS[name](r)
            except Exception:
                r.check(f"{name}：步骤执行出错", False, traceback.format_exc()[-900:])
    finally:
        dispose(sess)
    (OUT / "results.json").write_text(json.dumps({"ok": r.ok, "fail": r.fail, "lines": r.lines, "seconds": round(time.time() - t0, 1)}, ensure_ascii=False, indent=1))
    print(f"\n结果 {r.ok} ok / {r.fail} FAIL（{time.time() - t0:.0f} 秒）")
    sys.exit(1 if r.fail else 0)


if __name__ == "__main__":
    main()
