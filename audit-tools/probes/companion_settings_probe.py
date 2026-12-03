#!/usr/bin/env python3
"""AI 伴随设置分组探针（静音，不调用模型、不出声）。

验证「设置 → 智能 → AI 伴随」分组：
  1. 分组渲染在「交互」之后、「上下文」之前；四个触发时机分段按钮、六个对象复选框、tellAi 复选框都在；
  2. 点击分段按钮 / 复选框后，localStorage 里 sheetpi.ai.prefs.v1 的 companion 字段跟着变；
  3. 刷新页面后设置保持（持久化生效）；
  4. 浅色 / 深色主题各截一张图存证据。

运行（dev server 已在 http://localhost:5188 时）：
    .venv/bin/python3 audit-tools/probes/companion_settings_probe.py
输出：audit-tools/evidence/results/companion/（results.json + settings-light.png + settings-dark.png）
"""
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import PROJ, dispose, launch_chrome  # noqa: E402

OUT = PROJ / "audit-tools" / "evidence" / "results" / "companion"

OPEN_AI_SETTINGS = r"""
(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  document.querySelector('.settings-gear')?.click();
  await sleep(400);
  const tabs = [...document.querySelectorAll('.settings-tab')];
  const aiTab = tabs.find((b) => b.textContent?.trim() === '智能');
  aiTab?.click();
  await sleep(400);
  return { modalOpen: !!document.querySelector('.settings-modal'), aiTabClicked: !!aiTab };
})()"""

GROUP_STATE = r"""
(() => {
  const groups = [...document.querySelectorAll('.ai-settings .settings-group')];
  const titles = groups.map((g) => g.querySelector('.settings-group-title')?.textContent?.trim());
  const idx = titles.indexOf('AI 伴随');
  const group = idx >= 0 ? groups[idx] : null;
  if (!group) return { found: false, titles };
  const ls = localStorage.getItem('sheetpi.ai.prefs.v1');
  let companion = null;
  try { companion = JSON.parse(ls || 'null')?.companion ?? null; } catch { companion = null; }
  return {
    found: true,
    titles,
    index: idx,
    prevTitle: idx > 0 ? titles[idx - 1] : null,
    nextTitle: idx >= 0 && idx < titles.length - 1 ? titles[idx + 1] : null,
    segButtons: [...group.querySelectorAll('.seg .seg-btn')].map((b) => b.textContent?.trim()),
    segOn: group.querySelector('.seg .seg-btn.on')?.textContent?.trim(),
    checks: [...group.querySelectorAll('label.pref-check')].map((l) => ({
      label: l.textContent?.trim(),
      checked: !!l.querySelector('input[type=checkbox]')?.checked,
    })),
    notes: [...group.querySelectorAll('.pref-note')].map((n) => n.textContent?.trim()),
    companionInLs: companion,
  };
})()"""

INTERACT = r"""
(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const group = [...document.querySelectorAll('.ai-settings .settings-group')]
    .find((g) => g.querySelector('.settings-group-title')?.textContent?.trim() === 'AI 伴随');
  if (!group) return { error: 'group missing' };
  const ls = () => {
    try { return JSON.parse(localStorage.getItem('sheetpi.ai.prefs.v1') || 'null')?.companion ?? null; }
    catch { return null; }
  };
  const clickSeg = (txt) => {
    const b = [...group.querySelectorAll('.seg-btn')].find((x) => x.textContent?.trim() === txt);
    b?.click();
    return !!b;
  };
  const setCheck = (txt, want) => {
    const lab = [...group.querySelectorAll('label.pref-check')].find((l) => l.textContent?.trim() === txt);
    const box = lab?.querySelector('input[type=checkbox]');
    if (!box) return false;
    if (box.checked !== want) box.click();
    return true;
  };
  const r = { companionBefore: ls() };
  r.clickedOff = clickSeg('关'); await sleep(200); r.lsAfterOff = ls();
  r.clicked5s = clickSeg('停留 5 秒'); await sleep(200); r.lsAfter5s = ls();
  r.uncheckedChart = setCheck('图表', false); await sleep(200); r.lsAfterChartOff = ls();
  r.recheckedChart = setCheck('图表', true); await sleep(200); r.lsAfterChartBack = ls();
  r.uncheckedTell = setCheck('把停留位置告诉 AI', false); await sleep(200); r.lsAfterTellOff = ls();
  r.recheckedTell = setCheck('把停留位置告诉 AI', true); await sleep(200); r.lsAfterTellBack = ls();
  return r;
})()"""


def theme_js(label: str) -> str:
    """切主题（设置 → 外观 → 风格）再回到「智能」页。"""
    return r"""
(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const theme = %s;
  const tabs = [...document.querySelectorAll('.settings-tab')];
  const apTab = tabs.find((b) => b.textContent?.trim() === '外观');
  apTab?.click(); await sleep(300);
  const opt = [...document.querySelectorAll('.theme-opt')].find((b) => b.textContent?.includes(theme));
  opt?.click(); await sleep(300);
  const aiTab = tabs.find((b) => b.textContent?.trim() === '智能');
  aiTab?.click(); await sleep(300);
  const group = [...document.querySelectorAll('.ai-settings .settings-group')]
    .find((g) => g.querySelector('.settings-group-title')?.textContent?.trim() === 'AI 伴随');
  group?.scrollIntoView({ block: 'center' }); await sleep(300);
  return { themeSet: !!opt, dataTheme: document.documentElement.dataset.theme, modalOpen: !!document.querySelector('.settings-modal') };
})()""" % json.dumps(label)


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    results = {}
    chrome, sess = launch_chrome(prefix="companion-settings")
    try:
        if not sess.open_app():
            # 刚改完源码 Vite 会重新优化并刷新页面，稍等再试一次
            time.sleep(8)
            if not sess.open_app():
                print("页面未就绪：确认 dev server 在 http://localhost:5188 且为 dev 构建")
                return 2
        results["open"] = sess.ev(OPEN_AI_SETTINGS)
        results["group"] = sess.ev(GROUP_STATE)
        results["interact"] = sess.ev(INTERACT)

        # 刷新后保持（localStorage 持久化）
        sess.send("Page.navigate", {"url": "http://localhost:5188/"})
        if not sess.open_app():
            print("刷新后页面未就绪")
            return 2
        results["afterReloadOpen"] = sess.ev(OPEN_AI_SETTINGS)
        results["afterReload"] = sess.ev(GROUP_STATE)

        # 主题截图：浅色 / 深色（都停在「智能」页的 AI 伴随分组上）
        results["themeLight"] = sess.ev(theme_js("浅色"))
        sess.shot(OUT / "settings-light.png")
        results["themeDark"] = sess.ev(theme_js("深色"))
        sess.shot(OUT / "settings-dark.png")

        # 简要校验汇总
        g = results.get("group", {})
        ir = results.get("interact", {})
        ar = results.get("afterReload", {})
        checks = {
            "分组存在且在交互之后、上下文之前": g.get("found") and g.get("prevTitle") == "交互" and g.get("nextTitle") == "上下文",
            "四个分段按钮": g.get("segButtons") == ["关", "立即", "停留 2 秒", "停留 5 秒"],
            "默认选中停留 2 秒": g.get("segOn") == "停留 2 秒",
            "六个对象复选框+tellAi 共七个且全勾选": len(g.get("checks", [])) == 7 and all(c.get("checked") for c in g.get("checks", [])),
            "说明文字两条": len(g.get("notes", [])) == 2,
            "点关→localStorage off": ir.get("lsAfterOff", {}).get("trigger") == "off",
            "点5秒→localStorage 5s": ir.get("lsAfter5s", {}).get("trigger") == "5s",
            "取消图表→objects.chart=false": ir.get("lsAfterChartOff", {}).get("objects", {}).get("chart") is False,
            "重勾图表→objects.chart=true": ir.get("lsAfterChartBack", {}).get("objects", {}).get("chart") is True,
            "取消tellAi→false": ir.get("lsAfterTellOff", {}).get("tellAi") is False,
            "重勾tellAi→true": ir.get("lsAfterTellBack", {}).get("tellAi") is True,
            "刷新后 trigger 保持 5s": ar.get("companionInLs", {}).get("trigger") == "5s" and ar.get("segOn") == "停留 5 秒",
        }
        results["asserts"] = checks
        bad = [k for k, v in checks.items() if not v]
        print(json.dumps(checks, ensure_ascii=False, indent=1))
        print(f"截图：{OUT / 'settings-light.png'}、{OUT / 'settings-dark.png'}")
        print(f"结果: {len(checks) - len(bad)} ok, {len(bad)} FAIL" + (f"（未通过：{'、'.join(bad)}）" if bad else ""))
        return 1 if bad else 0
    finally:
        dispose(sess)
        (OUT / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
