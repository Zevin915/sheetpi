#!/usr/bin/env python3
"""视觉走查：文字对比度、布局问题、截图（静音；不打开语音助手面板）。

做什么：
  1. 依次切换 6 个主题（浅色、深色、春、夏、秋、冬），在每个主题下把主要界面打开一遍：
     主界面（标题栏、标签栏、工具栏、公式栏、状态栏）、智能侧栏（未连接 / 带表格和代码的对话 /
     工具调用卡 / 删除类确认卡 / @ 补全）、设置的各个页签、帮助中心、结构面板、
     插入图表弹窗的各个标签页、汇总表弹窗、页面浮层、右键菜单，以及工具栏和格式栏上每个按钮打开的弹层或弹窗。
  2. 每个界面上：
     - 逐个量 DOM 里可见文字的对比度：文字颜色（乘上祖先的不透明度）对实际背景色（沿祖先把半透明底色叠起来算），
       按通用的可读性标准判定——正文要 4.5:1，大字（≥24px，或 ≥19px 加粗）要 3:1；
     - 找布局问题：被截断的文字、超出窗口的元素、小于 24×24 的点击目标、互相重叠的按钮。
  3. 截图，并打印汇总表。

不看的地方：画布里的单元格文字（不是 DOM，深色主题的画布对比度由 verify_fixes.py 的 2.22 用截图取样）、
页面 iframe 里的内容（页面自己的样式）、语音助手面板（按要求不打开）、桌面端才有的窗口。

运行（在 sheetpi 目录下；需要 dev server 已启动；不调用模型、不出声）：
    .venv/bin/python3 audit-tools/probes/visual_audit.py                      # 全部主题
    .venv/bin/python3 audit-tools/probes/visual_audit.py --themes light dark  # 只跑这些主题
    .venv/bin/python3 audit-tools/visual_audit.py --no-shots                  # 不截图，只量
    VA_OUT=audit-tools/.work/out/visual_audit_after .venv/bin/python3 audit-tools/probes/visual_audit.py   # 改完再量一遍，和之前对比

输出：audit-tools/.work/out/visual_audit/results.json（全部数据）、shots/*.png（截图）；
      标准输出是汇总表。退出码：正常状态下（不算禁用的控件）只要有对比度不达标的文字就是 1，否则 0。

2026-11-25 的结果：修改前 6 个主题 228 个界面状态、6773 处可见文字里，正常状态下 1833 处不达标；
      调整各主题的文字色等之后是 0 处（只剩禁用状态的按钮，属于合理做法）。

局限：背景色是按 CSS 算出来的，遇到渐变底、图片底、或文字压在别的图层上时只能近似；
      被遮罩压暗的界面不在量测范围内（只量当前打开的那一层）。
"""
import argparse
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import WORK, dispose, launch_chrome  # noqa: E402

THEMES = [("light", "浅色"), ("dark", "深色"), ("spring", "春"), ("summer", "夏"), ("autumn", "秋"), ("winter", "冬")]
# 点击后可能弹出系统对话框、切换整体布局、或属于语音功能的按钮：不点（只量它们本身的文字）
BLOCK = r"语音|麦克风|录音|实时|唤醒|打开|保存|另存|导出|下载|智能|助手|原生|朗读|极简|新建|页面"

SAMPLE = r"""(async () => {
  const S = window.__SHEETPI__; const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const N = (v, s) => ({ v, t: 2, ...(s ? { s } : {}) }), T = (v, s) => ({ v, t: 1, ...(s ? { s } : {}) });
  const cats = ['华东', '华南', '华北', '西南', '华中'];
  const rows = [
    { 0: T('区域销售月报（2026 年 1 月）', 't') },
    { 0: T('区域', 'h'), 1: T('省份', 'h'), 2: T('日期', 'h'), 3: T('销售额', 'h'), 4: T('完成率', 'h'), 5: T('负责人', 'h'), 6: T('备注', 'h') },
  ];
  const prov = ['上海', '广东', '北京', '四川', '湖北', '江苏', '浙江', '山东'];
  for (let i = 0; i < 18; i++) {
    rows.push({ 0: T(cats[i % 5]), 1: T(prov[i % 8]), 2: N(45292.3333 + i, 'd'), 3: N(120000 + i * 35750, 'n'),
      4: N(0.62 + i * 0.017, 'p'), 5: T(['张伟', '李娜', '王强', '刘敏'][i % 4]), 6: T(i % 3 === 0 ? '重点客户' : '') });
  }
  const snap = { id: 'demo', name: 'demo', sheetOrder: ['s1'],
    styles: { d: { n: { pattern: 'yyyy-mm-dd' } }, n: { n: { pattern: '#,##0.00' } }, p: { n: { pattern: '0.0%' } },
      h: { bl: 1, bg: { rgb: '#1f2937' }, cl: { rgb: '#ffffff' } }, t: { bl: 1, fs: 14 } },
    sheets: { s1: { id: 's1', name: '销售明细', rowCount: 200, columnCount: 12, cellData: rows,
      mergeData: [{ startRow: 0, startColumn: 0, endRow: 0, endColumn: 6 }], freeze: { xSplit: 0, ySplit: 2, startRow: 2, startColumn: 0 } } } };
  await S.loadSnapshot(snap, '区域销售月报.xlsx', null); await sleep(1200);
  const sh = S.api.getActiveWorkbook().getActiveSheet();
  for (const [c, w] of [[0, 120], [1, 90], [2, 120], [3, 130], [4, 90], [5, 90], [6, 120]]) sh.setColumnWidth(c, w);
  sh.setActiveRange(sh.getRange(2, 0, 5, 4));
  // 数值列用 D 列（销售额，千分位格式）；百分比/日期格式的列现在做图是空的（见本轮修复）
  await S.runTask('chart-create', { range: 'A2:D9', kind: 'bar', title: '各省销售额', valueCols: [3] });
  await sleep(1200);
  return true;
})()"""

# 量测函数：挂在 window.__va 上，每个界面上调用一次
VA = r"""
window.__va = {
  parse(c) {
    const m = /^rgba?\(([^)]+)\)$/.exec(String(c || '').trim()); if (!m) return null;
    const p = m[1].split(/[\s,\/]+/).filter(Boolean).map(Number);
    if (p.length < 3 || p.slice(0, 3).some(Number.isNaN)) return null;
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 && !Number.isNaN(p[3]) ? p[3] : 1 };
  },
  lum(c) { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); },
  ratio(a, b) { const la = this.lum(a), lb = this.lum(b); return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05); },
  blend(top, bot) { const a = top.a + bot.a * (1 - top.a); if (a <= 0) return { r: 255, g: 255, b: 255, a: 0 }; return { r: (top.r * top.a + bot.r * bot.a * (1 - top.a)) / a, g: (top.g * top.a + bot.g * bot.a * (1 - top.a)) / a, b: (top.b * top.a + bot.b * bot.a * (1 - top.a)) / a, a }; },
  hex(c) { const h = (v) => Math.round(v).toString(16).padStart(2, '0'); return '#' + h(c.r) + h(c.g) + h(c.b) + (c.a < 0.999 ? '(' + c.a.toFixed(2) + ')' : ''); },
  key(el) {
    const cls = (e) => (typeof e.className === 'string' ? e.className.trim().split(/\s+/).filter((c) => c && !/^(on|active|open|show|selected)$/.test(c)) : []);
    let base = el.tagName.toLowerCase() + (cls(el).length ? '.' + cls(el).slice(0, 3).join('.') : '');
    let p = el.parentElement, hops = 0;
    while (p && hops < 5 && !/^(HTML|BODY)$/.test(p.tagName)) { const pc = cls(p); if (pc.length) { base += ' < ' + p.tagName.toLowerCase() + '.' + pc.slice(0, 2).join('.'); break; } p = p.parentElement; hops++; }
    return base;
  },
  ownText(el) { return [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim(); },
  shown(el) {
    if (el.closest('svg,script,style,noscript,template,option,canvas')) return false;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  },
  effOpacity(el) { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const v = parseFloat(getComputedStyle(e).opacity); if (!Number.isNaN(v)) o *= v; } return o; },
  effBg(el) {
    // 沿祖先往上走：越靠近文字的层越在上面，所以已积累的底色要盖在祖先的底色之上
    let bg = null, grad = null;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const cs = getComputedStyle(e);
      let layer = this.parse(cs.backgroundColor);
      if ((!layer || layer.a === 0) && !grad && cs.backgroundImage && cs.backgroundImage !== 'none') {
        const first = this.parse(cs.backgroundImage.match(/rgba?\([^)]+\)/)?.[0]);
        if (first && first.a > 0) { layer = first; grad = this.key(e); }
      }
      if (layer && layer.a > 0) bg = bg ? this.blend(bg, layer) : layer;
      if (bg && bg.a >= 0.999) break;
    }
    if (!bg || bg.a < 0.999) { const root = this.parse(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 }; bg = bg ? this.blend(bg, root) : root; }
    return { bg: this.blend(bg, { r: 255, g: 255, b: 255, a: 1 }), grad };
  },
  textItems(root) {
    const out = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (el === root && root === document.documentElement) continue;
      if (!this.shown(el)) continue;
      const text = this.ownText(el);
      if (text) out.push({ el, text, pseudo: '' });
      const ph = el.getAttribute && el.getAttribute('placeholder');
      if (ph && /^(INPUT|TEXTAREA)$/.test(el.tagName)) out.push({ el, text: ph, pseudo: 'placeholder' });
    }
    return out;
  },
  contrast(root) {
    const fails = [], small = []; let total = 0;
    for (const it of this.textItems(root)) {
      const el = it.el; const cs = getComputedStyle(el, it.pseudo ? '::placeholder' : null);
      const fg0 = this.parse(cs.color); if (!fg0) continue;
      const { bg, grad } = this.effBg(el);
      const op = this.effOpacity(el); if (op < 0.05) continue;
      const fg = { r: fg0.r, g: fg0.g, b: fg0.b, a: fg0.a * op };
      const flat = this.blend(fg, bg);
      const size = parseFloat(cs.fontSize) || 13; const w = parseInt(cs.fontWeight) || 400;
      const large = size >= 24 || (size >= 18.66 && w >= 700);
      const ratio = this.ratio(flat, bg); const need = large ? 3 : 4.5;
      total++;
      const disabled = !!(el.matches?.(':disabled') || el.closest('[disabled],[aria-disabled="true"],.disabled,.is-disabled'));
      const rec = { key: this.key(el), text: (it.pseudo ? '[占位] ' : '') + it.text.slice(0, 28), fg: this.hex(fg0), opacity: op < 0.999 ? +op.toFixed(2) : 1, bg: this.hex(bg), size, weight: w, large, ratio: +ratio.toFixed(2), need, disabled, grad: grad || '' };
      if (ratio < need) fails.push(rec);
      if (size < 11 && !disabled) small.push(rec);
    }
    return { total, fails, small };
  },
  layout(root) {
    const issues = [];
    const inScroller = (el) => { for (let p = el.parentElement; p && p !== root.parentElement; p = p.parentElement) { const cs = getComputedStyle(p); if (/auto|scroll|hidden/.test(cs.overflowX + cs.overflowY) && (p.scrollWidth > p.clientWidth + 1 || p.scrollHeight > p.clientHeight + 1)) return true; } return false; };
    const els = root === document.documentElement ? [...document.body.querySelectorAll('*')] : [root, ...root.querySelectorAll('*')];
    for (const el of els) {
      if (!this.shown(el) || el.closest('svg,script,style')) continue;
      const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); const text = this.ownText(el);
      if (text && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2 && /hidden|clip/.test(cs.overflowX)) issues.push({ kind: 'truncated', key: this.key(el), text: text.slice(0, 28), clientWidth: el.clientWidth, scrollWidth: el.scrollWidth });
      if (!inScroller(el) && (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1 || r.top < -1)) issues.push({ kind: 'offscreen', key: this.key(el), text: text.slice(0, 20), box: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], viewport: [innerWidth, innerHeight] });
      if ((el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') && Math.min(r.width, r.height) < 24)
        issues.push({ kind: 'small-target', key: this.key(el), text: (el.title || el.getAttribute('aria-label') || text || '').slice(0, 20), w: Math.round(r.width), h: Math.round(r.height) });
    }
    // 互相重叠的按钮（谁也不包含谁，重叠面积超过较小者的 30%）
    const btns = els.filter((el) => this.shown(el) && (/^BUTTON$/.test(el.tagName) || el.getAttribute('role') === 'button') && !el.closest('button'));
    for (let i = 0; i < btns.length; i++) for (let j = i + 1; j < btns.length; j++) {
      const a = btns[i].getBoundingClientRect(), b = btns[j].getBoundingClientRect();
      if (a.contains?.(b)) continue;
      if (btns[i].contains(btns[j]) || btns[j].contains(btns[i])) continue;
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 0 && h > 0 && w * h > 0.3 * Math.min(a.width * a.height, b.width * b.height)) issues.push({ kind: 'overlap', key: this.key(btns[i]) + ' × ' + this.key(btns[j]), area: Math.round(w * h) });
    }
    return issues;
  },
  audit(state, sel) {
    const roots = sel ? [...document.querySelectorAll(sel)] : [document.documentElement];
    let total = 0; const fails = [], small = [], layout = [];
    for (const root of roots) {
      if (sel && !this.shown(root)) continue;
      const c = this.contrast(root); total += c.total; for (const f of c.fails) fails.push({ state, ...f }); for (const f of c.small) small.push({ state, ...f });
      for (const l of this.layout(root)) layout.push({ state, ...l });
    }
    return { total, fails, small, layout };
  },
  auditEl(state, el) {
    const c = this.contrast(el);
    return { total: c.total, fails: c.fails.map((f) => ({ state, ...f })), small: c.small.map((f) => ({ state, ...f })), layout: this.layout(el).map((l) => ({ state, ...l })) };
  },
};
"""

# 把系统的确认/提示框换成空操作（避免页面被对话框卡住），并记录被谁触发；文件选择器一律按“用户取消”处理
STUBS = r"""(() => {
  window.__vaDialogs = [];
  const wrap = (name) => { const orig = window[name]; window[name] = function (...a) { window.__vaDialogs.push(name + ': ' + String(a[0]).slice(0, 40)); return name === 'confirm' ? false : name === 'prompt' ? null : undefined; }; return orig; };
  if (!window.__vaStubbed) { window.__vaOrig = { confirm: wrap('confirm'), alert: wrap('alert'), prompt: wrap('prompt') }; window.__vaStubbed = true; }
  window.showOpenFilePicker = async () => { throw new DOMException('aborted', 'AbortError'); };
  window.showSaveFilePicker = async () => { throw new DOMException('aborted', 'AbortError'); };
  return true;
})()"""

OVERLAYS = r""".modal, .modal-mask, .popover, [class*="popover"], [class*="dropdown"], [class*="popup"], [role="menu"], [role="dialog"], [class*="context-menu"], [class*="univer-menu"], .toast, .agent-suggest, .meta-panel, .skill-center, .page-overlay, [class*="color-panel"], [class*="color-picker"]"""

BLOCK_RE = r"/语音|麦克风|录音|实时|唤醒|打开|保存|另存|导出|下载|原生|朗读|删除/"

# 工具栏 / 格式栏上可以点的按钮（排除可能弹系统对话框或改变整体布局的）
TOOLBAR_BTNS = r"""(() => {
  const BLOCK = __BLOCK__;
  const sel = '.actionbar button, .formatbar button, .formulabar button';
  return [...document.querySelectorAll(sel)].filter((b) => b.getClientRects().length && !BLOCK.test((b.title || '') + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '').trim()))
    .map((b, i) => ({ i, title: (b.title || b.getAttribute('aria-label') || (b.textContent || '').trim()).slice(0, 16), sel: b.closest('.actionbar') ? 'actionbar' : b.closest('.formatbar') ? 'formatbar' : 'formulabar' }));
})()""".replace("__BLOCK__", BLOCK_RE)

# 点第 idx 个按钮，把它打开的弹层 / 弹窗记到 window.__vaOpened
OPEN_TOOLBAR_TMPL = r"""(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const BLOCK = __BLOCK__; const sel = '.actionbar button, .formatbar button, .formulabar button';
  const btns = [...document.querySelectorAll(sel)].filter((b) => b.getClientRects().length && !BLOCK.test((b.title || '') + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '').trim()));
  const b = btns[__IDX__]; if (!b) return { err: 'button missing' };
  const vis = (e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const ov = () => [...document.querySelectorAll(__OV__)].filter(vis);
  const before = new Set(ov());
  const d0 = window.__vaDialogs.length;
  b.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window })); await sleep(350);
  let fresh = ov().filter((e) => !before.has(e));
  if (!fresh.length) { b.click(); await sleep(500); fresh = ov().filter((e) => !before.has(e)); }
  fresh = fresh.filter((e) => !fresh.some((o) => o !== e && o.contains(e)));
  const roots = fresh.map((e) => ({ el: e, cls: (e.className || '').toString().slice(0, 40) }));
  window.__vaOpened = fresh;
  return { roots: roots.map((r) => r.cls), dialogs: window.__vaDialogs.slice(d0) };
})()"""


def open_toolbar(idx):
    return OPEN_TOOLBAR_TMPL.replace("__BLOCK__", BLOCK_RE).replace("__OV__", json.dumps(OVERLAYS)).replace("__IDX__", str(idx))


AUDIT_OPENED = r"""(() => {
  const opened = window.__vaOpened || []; let total = 0; const fails = [], layout = [];
  opened.forEach((el, i) => { const r = window.__va.auditEl(%s + '#' + i, el); total += r.total; fails.push(...r.fails); layout.push(...r.layout); });
  return { total, fails, layout };
})()"""

CLOSE_ALL = r"""(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const vis = (e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  for (let k = 0; k < 4; k++) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    [...document.querySelectorAll('.modal-mask')].filter(vis).forEach((m) => m.click());
    document.querySelector('.settings-close')?.click();
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await sleep(250);
    if (![...document.querySelectorAll('.modal-mask, .popover, [class*="popover"], [role="menu"]')].some(vis)) break;
  }
  return [...document.querySelectorAll(%r)].filter(vis).map((e) => (e.className || '').toString().slice(0, 30));
})()""" % OVERLAYS


def ev_js(body):
    return "(async () => {\n" + body + "\n})()"


class Runner:
    def __init__(self, sess, out: Path, shots: bool):
        self.sess, self.out, self.shots = sess, out, shots
        self.ev, self.send = sess.ev, sess.send
        self.results = {"contrast": [], "small": [], "layout": [], "states": [], "leftover": []}
        self.n_shot = 0

    def shot(self, name):
        if not self.shots:
            return
        safe = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in name)[:60]
        path = self.out / "shots" / f"{safe}.png"
        self.sess.shot(path)
        self.n_shot += 1

    def collect(self, res, theme):
        if not res or not isinstance(res, dict):
            return
        for f in res.get("fails", []):
            self.results["contrast"].append({"theme": theme, **f})
        for l in res.get("layout", []):
            self.results["layout"].append({"theme": theme, **l})
        for f in res.get("small", []):
            self.results["small"].append({"theme": theme, **f})

    def audit(self, theme, state, sel=None, do_shot=False, settle=0.5):
        """量当前界面（或 sel 选中的那一层）。"""
        time.sleep(settle)
        res = self.ev(f"window.__va.audit({json.dumps(state)}, {json.dumps(sel) if sel else 'null'})")
        self.collect(res, theme)
        self.results["states"].append({"theme": theme, "state": state, "textCount": res["total"], "failCount": len(res["fails"])})
        if do_shot:
            self.shot(f"{theme}__{state}")
        return res

    def click(self, js, wait=0.5):
        self.ev(f"(() => {{ const el = {js}; if (el) el.click(); return !!el; }})()")
        time.sleep(wait)

    def theme(self, label):
        self.click("document.querySelector('button.settings-gear')", 0.6)
        self.ev("[...document.querySelectorAll('.settings-tab')].find(b => b.textContent.trim() === '外观')?.click(); true")
        time.sleep(0.4)
        ok = self.ev(f"[...document.querySelectorAll('.theme-opt')].find(b => b.textContent.includes({json.dumps(label)}))?.click(); true")
        time.sleep(0.5)
        self.click("document.querySelector('.settings-close')", 0.8)
        return ok

    def sidebar(self, open_):
        """让智能侧栏处于打开 / 关闭的确定状态（打开页面时应用会自动把侧栏也打开）。"""
        for _ in range(2):
            is_open = bool(self.ev("!!document.querySelector('.agent-sidebar') && document.querySelector('.agent-sidebar').getClientRects().length > 0"))
            if is_open == open_:
                return
            if is_open:
                self.ev("document.querySelector('.agent-head-actions .agent-icon-btn[title=\"关闭\"]')?.click(); true")
            else:
                self.ev("document.querySelector('button[aria-label=\"打开智能侧边栏\"]')?.click(); true")
            time.sleep(0.9)
        raise RuntimeError("侧栏开关状态没有达到预期")

    def sample(self):
        self.ev(SAMPLE)
        time.sleep(0.6)

    def run_theme(self, key, label, full):
        t = label
        if key != "light":
            if not self.theme(label):
                raise RuntimeError(f"找不到主题按钮：{label}")
        self.ev(STUBS)
        self.ev(VA)
        # 主界面 + 常驻的几条栏
        self.sample()
        self.audit(t, "主界面", None, do_shot=full)
        for sel, name in [(".titlebar", "标题栏"), (".doc-tabs", "标签栏"), (".actionbar", "工具栏"), (".formatbar", "格式栏"), (".formulabar", "公式栏"), (".statusbar", "状态栏")]:
            if self.ev(f"!!document.querySelector({json.dumps(sel)})"):
                self.audit(t, name, sel)
        # 智能侧栏：未连接
        self.sidebar(False)
        self.sidebar(True)
        self.audit(t, "侧栏-未连接", ".agent-sidebar", do_shot=full)
        if full:
            # 带表格、列表、代码的对话；一张工具调用卡；一张删除类确认卡
            self.ev(r"""(() => {
              const S = window.__SHEETPI__; let n = 0;
              const reply = '## 处理结果\n\n已把 **异常值** 标出来，共 3 处。`完成率` 低于 60% 的有两行。\n\n| 区域 | 销售额 | 完成率 |\n|---|---:|---:|\n| 华东 | 120,000.00 | 62.0% |\n| 华南 | 155,750.00 | 63.7% |\n| 华北 | 191,500.00 | 65.4% |\n\n- 华东低于均值\n- 华南是重点客户\n\n```js\nconst total = rows.reduce((a, b) => a + b[3], 0);\nconsole.log(total);\n```\n\n> 提示：数据只统计了前 18 行。\n\n需要我继续按省份拆分吗？';
              S.agentMock = async () => { n++; if (n === 1) return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_context', arguments: '{}' } }] } }] };
                if (n === 2) return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'task', arguments: JSON.stringify({ task: 'format-style', params: { range: 'A1:B2', bold: true } }) } }] } }] };
                if (n === 3) return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c3', type: 'function', function: { name: 'task', arguments: JSON.stringify({ task: 'save' }) } }] } }] };
                return { choices: [{ message: { role: 'assistant', content: reply } }] }; };
              return true; })()""")
            send = r"""(async () => {
              const sleep = (ms) => new Promise(r => setTimeout(r, ms));
              const ta = document.querySelector('.agent-inputbox textarea');
              const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
              const sendOnce = async (text) => { set.call(ta, text); ta.dispatchEvent(new Event('input', { bubbles: true })); await sleep(150); document.querySelector('.agent-composer .agent-btn.primary')?.click(); await sleep(1600); };
              await sendOnce('帮我看一下这列金额有没有异常'); await sendOnce('把表头加粗，然后保存'); await sendOnce('再总结一下');
              return document.querySelectorAll('.agent-msg').length; })()"""
            self.ev(send)
            self.audit(t, "侧栏-对话", ".agent-sidebar", do_shot=True)
            # 删除类确认卡：上一条里的“保存”如果还在等确认，就在这里；没有就单独触发一张
            if not self.ev("!!document.querySelector('.agent-confirm')"):
                self.ev(r"""(() => { const S = window.__SHEETPI__; let n = 0; S.agentMock = async () => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c9', type: 'function', function: { name: 'task', arguments: JSON.stringify({ task: 'delete-sheet', params: { name: '销售明细' } }) } }] } }] }); return true; })()""")
                self.ev(r"""(async () => { const sleep = (ms) => new Promise(r => setTimeout(r, ms)); const ta = document.querySelector('.agent-inputbox textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(ta, '删除临时表'); ta.dispatchEvent(new Event('input', { bubbles: true })); await sleep(150); document.querySelector('.agent-composer .agent-btn.primary')?.click(); await sleep(1600); return true; })()""")
            if self.ev("!!document.querySelector('.agent-confirm')"):
                self.audit(t, "侧栏-删除确认卡", ".agent-sidebar", do_shot=True)
                self.ev("[...document.querySelectorAll('.agent-confirm button')].find(b => !/primary/.test(b.className))?.click(); true")
                time.sleep(0.5)
            # @ 补全
            self.ev(r"""(() => { const ta = document.querySelector('.agent-inputbox textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(ta, '汇总 @'); ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()""")
            self.audit(t, "侧栏-@补全", ".agent-sidebar", do_shot=True)
            self.ev("delete window.__SHEETPI__.agentMock; true")
        self.sidebar(False)
        # 设置：各个页签
        self.click("document.querySelector('button.settings-gear')", 0.7)
        tabs = self.ev("[...document.querySelectorAll('.settings-tab')].map(b => b.textContent.trim())")
        for tab in tabs or []:
            self.ev(f"[...document.querySelectorAll('.settings-tab')].find(b => b.textContent.trim() === {json.dumps(tab)})?.click(); true")
            time.sleep(0.5)
            self.audit(t, f"设置-{tab}", ".settings-modal, .settings-panel, .modal.settings, [class*=\"settings\"]", do_shot=(full or tab in ("智能", "通用", "外观")))
        self.click("document.querySelector('.settings-close')", 0.5)
        # 帮助中心
        if self.ev("!!document.querySelector('.help-btn')"):
            self.click("document.querySelector('.help-btn')", 0.8)
            self.audit(t, "帮助中心", ".help-modal", do_shot=full)
            self.ev("document.querySelector('.help-modal')?.closest('.modal-mask')?.click(); true")
            time.sleep(0.5)
        # 结构面板
        meta_btn = "document.querySelector('button[title*=\"结构\"]')"
        if self.ev(f"!!({meta_btn})"):
            self.click(meta_btn, 0.8)
            self.audit(t, "结构面板", ".meta-panel", do_shot=full)
            self.click("document.querySelector('.meta-close')", 0.5)
            self.ev(CLOSE_ALL)
            time.sleep(0.3)
        # 汇总表弹窗
        self.ev("(async () => { const s = window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet(); s.setActiveRange(s.getRange(0, 0, 8, 4)); return true; })()")
        time.sleep(0.3)
        self.click("[...document.querySelectorAll('button')].find(b => b.title.startsWith('汇总表'))", 0.9)
        self.audit(t, "汇总表弹窗", ".summary-modal", do_shot=full)
        self.click("document.querySelector('.summary-modal')?.closest('.modal-mask')", 0.5)
        # 插入图表弹窗的各个标签页
        self.ev("(async () => { const s = window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet(); s.setActiveRange(s.getRange(0, 0, 8, 4)); return true; })()")
        time.sleep(0.3)
        self.click("[...document.querySelectorAll('button')].find(b => b.title.startsWith('插入图表'))", 1.0)
        self.audit(t, "图表弹窗", ".chart-modal", do_shot=full)
        chart_tabs = self.ev("[...document.querySelectorAll('.chart-modal button')].filter(b => /tab/i.test(b.className)).map(b => b.textContent.trim())")
        for tab in chart_tabs or []:
            self.ev(f"[...document.querySelectorAll('.chart-modal button')].find(b => /tab/i.test(b.className) && b.textContent.trim() === {json.dumps(tab)})?.click(); true")
            time.sleep(0.4)
            self.audit(t, f"图表弹窗-{tab}", ".chart-modal", do_shot=(full and tab in ("标签", "坐标轴")))
        self.click("document.querySelector('.chart-modal')?.closest('.modal-mask')", 0.5)
        # 工具栏 / 格式栏上的每个按钮
        btns = self.ev(TOOLBAR_BTNS) or []
        for b in btns:
            opened = self.ev(open_toolbar(b["i"]))
            if not isinstance(opened, dict) or "err" in opened:
                continue
            name = f"{b['sel']}-{b['title']}" + ("" if not opened.get("dialogs") else "-弹框")
            if opened.get("roots"):
                res = self.ev(AUDIT_OPENED % json.dumps(name))
                self.collect(res, t)
                self.results["states"].append({"theme": t, "state": name, "textCount": res["total"], "failCount": len(res["fails"]), "roots": opened["roots"]})
                if full and res.get("fails"): 
                    self.shot(f"{t}__{name}")
            if opened.get("dialogs"):
                self.results.setdefault("dialogs", []).append({"theme": t, "button": b["title"], "dialogs": opened["dialogs"]})
            if self.ev("!!document.querySelector('.toast') && !!document.querySelector('.toast').textContent.trim()"):
                self.collect(self.ev("window.__va.audit('提示条', '.toast')"), t)
            left = [x for x in (self.ev(CLOSE_ALL) or []) if "univer-popup" not in x and x != "toast"]
            time.sleep(0.25)
            if left:
                self.results["leftover"].append({"theme": t, "button": b["title"], "left": left})
                self.click("document.querySelector('.settings-close')", 0.3)
        # 页面浮层（只量浮层自己的工具栏和标签，不量 iframe 里的内容）
        self.ev(r"""(async () => { const S = window.__SHEETPI__; try { const p = await S.runTask('page-create', { title: '数据说明', html: '<!doctype html><html><body style="font-family:sans-serif"><h1>说明</h1><p>这是一个示例页面。</p></body></html>' }); await S.runTask('page-open', { id: p.id }); } catch (e) { return String(e); } return true; })()""")
        time.sleep(0.9)
        if self.ev("!!document.querySelector('.page-overlay')"):
            self.audit(t, "页面浮层", ".page-overlay", do_shot=full)
            self.ev("[...document.querySelectorAll('.page-actions button')].find(b => /返回表格/.test(b.textContent))?.click(); true")
            time.sleep(0.4)
        self.sidebar(False)
        self.ev(CLOSE_ALL)
        time.sleep(0.3)
        if self.ev("!!document.querySelector('.toast')"):
            self.ev("document.querySelectorAll('.toast').forEach((e) => e.remove()); true")
        # 右键菜单
        box = self.ev("(() => { const c = document.querySelector('.univer-container'); if (!c) return null; const r = c.getBoundingClientRect(); return { x: Math.round(r.left + Math.min(360, r.width / 2)), y: Math.round(r.top + Math.min(220, r.height / 2)) }; })()")
        if isinstance(box, dict):
            for typ in ("mousePressed", "mouseReleased"):
                self.send("Input.dispatchMouseEvent", {"type": typ, "x": box["x"], "y": box["y"], "button": "right", "clickCount": 1})
            time.sleep(0.7)
            res = self.ev(f"(() => {{ const m = [...document.querySelectorAll('[class*=\"context-menu\"], [class*=\"univer-menu\"], [role=\"menu\"]')].find((e) => e.getClientRects().length); if (!m) return null; return window.__va.auditEl({json.dumps('右键菜单')}, m); }})()")
            self.collect(res, t)
            if full and res:
                self.shot(f"{t}__右键菜单")
            self.ev(CLOSE_ALL)
            time.sleep(0.3)
        self.ev("delete window.__SHEETPI__.agentMock; true")


def summarize(results, out: Path):
    fails = results["contrast"]
    by = {}
    for f in fails:
        k = (f["theme"], f["key"], f["fg"], f["bg"], f["size"])
        row = by.setdefault(k, {"n": 0, "ratio": f["ratio"], "need": f["need"], "text": f["text"], "states": set(), "disabled": f["disabled"], "grad": f["grad"]})
        row["n"] += 1
        row["states"].add(f["state"])
        row["text"] = row["text"] if len(row["text"]) >= len(f["text"]) else f["text"]
    rows = sorted(by.items(), key=lambda kv: (kv[1]["ratio"]))
    audited = sum(s.get("textCount", 0) for s in results["states"])
    print(f"\n量了 {len(results['states'])} 个界面状态，可见文字 {audited} 处；对比度不达标 {len(fails)} 处，归并后 {len(rows)} 类")
    print(f"{'主题':4s} {'对比度':>6s} {'要求':>4s} {'字号':>5s} {'处数':>4s} {'前景':<22s} {'背景':<18s} 位置 | 示例文字")
    for (theme, key, fg, bg, size), r in rows[:140]:
        flag = ("[禁用态] " if r["disabled"] else "") + ("[渐变底] " if r["grad"] else "")
        print(f"{theme:4s} {r['ratio']:6.2f} {r['need']:4.1f} {size:5.1f} {r['n']:4d} {fg:<22s} {bg:<18s} {key[:60]} | {flag}{r['text'][:22]}")
    if len(rows) > 140:
        print(f"… 还有 {len(rows) - 140} 类，见 results.json")
    small = {}
    for f in results.get("small", []):
        k = (f["theme"], f["key"], f["size"])
        row = small.setdefault(k, {"n": 0, "text": f["text"], "states": set()})
        row["n"] += 1
        row["states"].add(f["state"])
    light_small = sorted(((k, v) for k, v in small.items() if k[0] == "浅色"), key=lambda kv: kv[0][2])
    print(f"\n字号偏小（小于 11px，浅色主题）{sum(v['n'] for _, v in light_small)} 处，{len(light_small)} 类")
    for (theme, key, size), v in light_small[:40]:
        print(f"  {size:4.1f}px {v['n']:3d} 处  {key[:64]}  | {v['text'][:20]}")
    lay = results["layout"]
    kinds = {}
    for l in lay:
        kinds.setdefault(l["kind"], {}).setdefault((l["theme"], l["key"]), set()).add(l["state"])
    print(f"\n布局问题 {len(lay)} 处")
    for kind, items in kinds.items():
        print(f"  [{kind}] {sum(1 for _ in lay if _['kind'] == kind)} 处，{len(items)} 类")
        if kind == "small-target":
            sizes = {}
            for l in lay:
                if l["kind"] == "small-target":
                    sizes.setdefault((l["theme"], l["key"]), (l["w"], l["h"], l["text"]))
            for (theme, key), (w, h, text) in sorted(sizes.items(), key=lambda kv: min(kv[1][0], kv[1][1]))[:30]:
                print(f"      {theme:4s} {w}×{h}  {key[:66]}  | {text[:14]}")
            continue
        for (theme, key), states in sorted(items.items(), key=lambda kv: -len(kv[1]))[:14]:
            print(f"      {theme:4s} {key[:70]}  （{len(states)} 个界面：{'、'.join(sorted(states))[:70]}）")
    if results.get("dialogs"):
        print("\n点了会弹系统对话框的按钮（已按取消处理）:", json.dumps(results["dialogs"], ensure_ascii=False)[:400])
    if results["leftover"]:
        print("关不掉的弹层:", json.dumps(results["leftover"], ensure_ascii=False)[:400])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--themes", nargs="*", default=[k for k, _ in THEMES])
    ap.add_argument("--no-shots", action="store_true")
    ap.add_argument("--full-themes", nargs="*", default=["light", "dark"], help="跑完整界面清单的主题；其它主题只跑常用界面")
    args = ap.parse_args()
    out = Path(os.environ.get("VA_OUT") or WORK / "out" / "visual_audit")
    (out / "shots").mkdir(parents=True, exist_ok=True)
    for old in (out / "shots").glob("*.png"):
        old.unlink()
    labels = dict(THEMES)
    chrome, sess = launch_chrome("va", window_size="1280,800", extra_args=("--hide-scrollbars",))
    try:
        sess.send("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 800, "deviceScaleFactor": 1, "mobile": False})
        if not sess.open_app():
            print("页面未就绪：确认 dev server 在运行"); sys.exit(2)
        time.sleep(1.2)
        run = Runner(sess, out, shots=not args.no_shots)
        for key in args.themes:
            t0 = time.time()
            run.run_theme(key, labels.get(key, key), full=key in args.full_themes)
            print(f"主题 {labels.get(key, key)}：{time.time() - t0:.0f} 秒", flush=True)
        (out / "results.json").write_text(json.dumps(run.results, ensure_ascii=False, indent=1), encoding="utf-8")
        summarize(run.results, out)
        print(f"\n结果：{out / 'results.json'}；截图 {run.n_shot} 张在 {out / 'shots'}")
        live = sum(1 for f in run.results["contrast"] if not f.get("disabled"))
    finally:
        dispose(sess)
    sys.exit(1 if live else 0)


if __name__ == "__main__":
    main()
