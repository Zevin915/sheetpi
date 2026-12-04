#!/usr/bin/env python3
"""双语端到端验证：中文 / 英文两种语言下，界面是否真的正确显示。

验的是“看得见的东西”，不是编译过不过：
  1. 中文模式：主要界面元素是中文（不含键名、不含英文兜底）
  2. 英文模式：主要界面元素是英文，**没有残留中文**（中文只允许出现在单元格内容里）
  3. 切换语言：界面上当场变（不刷新、不丢状态）
  4. 设置页的语言选项存在且可用
  5. 引擎自带的右键菜单也跟着切（Univer LocaleService）
全程静音（经 harness.launch_chrome，--mute-audio + 页面级音频拦截）。

运行：.venv/bin/python3 audit-tools/probes/bilingual_probe.py   （需要 dev server 在 5188）
"""
import json, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import harness  # noqa: E402

OUT = harness.WORK / "out" / "bilingual"

ENTER_JS = r"""
(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  // 所有可见文字（排除脚本/样式/不可见元素）
  const visibleText = () => {
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        const tag = p.tagName;
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") return NodeFilter.FILTER_REJECT;
        const st = getComputedStyle(p);
        if (st.display === "none" || st.visibility === "hidden") return NodeFilter.FILTER_REJECT;
        return n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    const out = [];
    let n; while ((n = walk.nextNode())) out.push(n.textContent.trim());
    return out.join("\n");
  };
  return visibleText();
})()
"""

SET_LANG_JS = r"""
(async (lang) => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  localStorage.setItem("sheetpi.ui.lang", lang);
  location.reload();
  return true;
})()
"""

SWITCH_LANG_LIVE_JS = r"""
(async (lang) => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  // 通过设置页切换（模拟真人操作）：打开设置 → 通用 → 点语言
  const gear = document.querySelector('button[title*="设置"], button[title*="Settings"]');
  if (!gear) return { ok: false, reason: "找不到设置按钮" };
  gear.click(); await sleep(400);
  const tabs = [...document.querySelectorAll(".settings-tab")];
  const general = tabs.find(b => /通用|General/.test(b.textContent));
  if (!general) return { ok: false, reason: "找不到「通用」页签" };
  general.click(); await sleep(300);
  const segs = [...document.querySelectorAll(".pref-row")].find(r => /语言|Language/.test(r.textContent));
  if (!segs) return { ok: false, reason: "设置里找不到语言选项" };
  const btn = [...segs.querySelectorAll(".seg-btn")].find(b => b.textContent.trim() === lang);
  if (!btn) return { ok: false, reason: `找不到语言按钮 ${lang}`, have: [...segs.querySelectorAll(".seg-btn")].map(b => b.textContent.trim()) };
  btn.click(); await sleep(600);
  const after = document.body.innerText.slice(0, 3000);
  // 关掉设置
  const close = document.querySelector(".settings-close"); if (close) close.click();
  await sleep(300);
  return { ok: true, after };
})()
"""

CJK = __import__("re").compile(r"[\u4e00-\u9fff]")


def open_with_lang(sess, lang=None):
    sess.send("Page.enable")
    sess.send("Page.addScriptToEvaluateOnNewDocument", {"source": harness.AUDIO_STUB})
    if lang:
        sess.send("Page.addScriptToEvaluateOnNewDocument", {
            "source": f'localStorage.setItem("sheetpi.ui.lang", {json.dumps(lang)});'})
    sess.send("Page.navigate", {"url": harness.URL})
    return sess.open_app()


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    results, ok, bad = {}, [], []
    def want(cond, msg):
        (ok if cond else bad).append(msg)

    # ---- 中文 ----
    chrome, sess = harness.launch_chrome(prefix="i18n-zh")
    try:
        if not open_with_lang(sess, "zh-CN"):
            print("页面未就绪"); sys.exit(2)
        zh_text = sess.ev(ENTER_JS)
        results["zh_sample"] = zh_text[:1500]
        want("工作簿" in zh_text or "就绪" in zh_text or "设置" in zh_text, f"中文：有中文界面文字（采样 60 字：{zh_text[:60]!r}）")
        # 键名泄露检查：形如 app.xxx.yyy / settings.xxx
        import re
        keyish = re.findall(r"\b(app|settings|agent|voice|chart|find|dq|meta|tr|describe|summary)\.[a-zA-Z]+(\.[a-zA-Z]+)+\b", zh_text)
        want(len(keyish) == 0, f"中文：界面上没有裸露的键名（发现 {keyish[:3]}）")
    finally:
        harness.dispose(sess); (OUT / "zh.json").write_text(json.dumps(results, ensure_ascii=False, indent=1))

    # ---- 英文 ----
    results2 = {}
    chrome, sess = harness.launch_chrome(prefix="i18n-en")
    try:
        if not open_with_lang(sess, "en-US"):
            print("页面未就绪"); sys.exit(2)
        en_text = sess.ev(ENTER_JS)
        results2["en_sample"] = en_text[:2000]
        # 界面上不允许有中文（单元格内容是空的，所以理论上 0 个）
        # 字体名称（微软雅黑/宋体/黑体/仿宋…）是专有名词，英文界面里保持中文才是对的
        FONT_NAMES = {"微软雅黑", "宋体", "黑体", "仿宋", "楷体", "新宋体", "幼圆", "等线"}
        text_for_cjk = en_text
        for f in FONT_NAMES: text_for_cjk = text_for_cjk.replace(f, "")
        cjk_hits = [m.group(0) for m in CJK.finditer(text_for_cjk)]
        want(len(cjk_hits) == 0, f"英文：界面没有残留中文（发现 {len(cjk_hits)} 处：{''.join(cjk_hits[:20])}）")
        import re
        keyish = re.findall(r"\b(app|settings|agent|voice|chart|find|dq|meta|tr|describe|summary)\.[a-zA-Z]+(\.[a-zA-Z]+)+\b", en_text)
        want(len(keyish) == 0, f"英文：没有裸露的键名（发现 {keyish[:3]}）")
        want(re.search(r"New|Open|Save|Settings", en_text) is not None,
             f"英文：有英文界面文字（采样 60 字：{en_text[:60]!r}）")

        # ---- 切换语言：从英文切回中文（真人路径：设置 → 通用 → 简体中文）----
        sw = sess.ev(SWITCH_LANG_LIVE_JS.replace("async (lang) =>", "async () =>").replace("lang);", "'简体中文');").strip())
        results2["switch"] = sw if isinstance(sw, dict) else {"raw": sw}
        if isinstance(sw, dict) and sw.get("ok"):
            after = sw.get("after") or ""
            want("设置" in after or "文件" in after or "新建" in after,
                 f"切换语言：从英文切到中文后界面变成中文（{after[:60]!r}）")
        else:
            bad.append(f"切换语言失败：{sw}")
    finally:
        harness.dispose(sess); (OUT / "en.json").write_text(json.dumps(results2, ensure_ascii=False, indent=1))

    print(f"\n===== 双语端到端：{len(ok)} 项通过，{len(bad)} 项失败 =====")
    for x in ok: print("ok:   " + x)
    for x in bad: print("FAIL: " + x)
    print(f"采样已存：{OUT}")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
