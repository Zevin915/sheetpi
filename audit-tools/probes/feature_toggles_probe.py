#!/usr/bin/env python3
"""「设置 → 功能显示」每个开关的界面探针：注册表里每个 key 都要有对应的界面元素，关掉消失、打开重现。

运行（dev server 在 5188；浏览器经静音 harness 启动）：
    SHEETPI_URL=http://localhost:5188/ .venv/bin/python3 audit-tools/probes/feature_toggles_probe.py
结果里每个布尔值都是断言（true = 通过）；有 false 或 PROBE_ERROR 时退出码为 1。以 _ 开头的键是原始数据。

做法：注册表直接从 src/appHelpers.ts 解析（单一事实来源）；每个开关单独验证，不一次性全关——
    loadFeatures() 在应用挂载时读 localStorage["sheetpi.features"]（App.tsx: useState(loadFeatures)），
    所以直接写 localStorage 再刷新即可生效；每个 key 走「默认可见 → 只关它 → 只开它」三轮检查。
    语音助手开关只判断 .siri-orb 按钮元素在不在 DOM，【绝不点击它】（会出声）。

特例：
    native   按钮只在桌面版（Tauri，isTauri）渲染，浏览器里永远不可见：默认/打开两相的预期值按运行环境算，
             隐藏相仍照常断言（元素必须消失）；该特例在结果里以 _native_env_note 说明。
    formatbar 总开关与 fbFont 用同一个代表元素（.fb-font）：总开关关掉整段格式区消失，此时细分开关全为默认开，
             所以 .fb-font 的显隐同时体现两者；细分开关各自另有独立验证。
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run, failed_flags, js, PROJ  # noqa: E402

IS_TAURI_IN_BROWSER = False   # 本探针跑在 headless Chrome 里，isTauri 恒为假

# ---------- 注册表：从 src/appHelpers.ts 解析（与 scripts/test-feature-toggles.ts 同一正则） ----------

REG_PATH = os.path.join(PROJ, "src", "appHelpers.ts")


def parse_registry():
    src = open(REG_PATH, encoding="utf-8").read()
    block = src[src.index("export const FEATURE_GROUPS"): src.index("export const FEATURE_DEFS")]
    items = re.findall(
        r'\{\s*key:\s*"([A-Za-z0-9]+)",\s*label:\s*"([^"]*)"(?:,\s*subOf:\s*"([A-Za-z0-9]+)")?\s*\}',
        block)
    return [(k, label, sub) for (k, label, sub) in items]


REGISTRY = parse_registry()
# 冒烟用：FEATURE_PROBE_LIMIT=3 只跑前 3 个 key（默认 0 = 全量 54 个）
try:
    _limit = int(os.environ.get("FEATURE_PROBE_LIMIT", "0"))
except ValueError:
    _limit = 0
if _limit > 0:
    REGISTRY = REGISTRY[:_limit]
# 冒烟用：FEATURE_PROBE_ONLY=footerSum,zoomCtl 只跑指定的 key
_only = [k for k in os.environ.get("FEATURE_PROBE_ONLY", "").split(",") if k]
if _only:
    REGISTRY = [x for x in REGISTRY if x[0] in set(_only)]

# ---------- key → 界面元素选择器（54 个一个都不能少；缺了会在结果里报 selector_missing） ----------

SELECTORS = {
    # 文件
    "new": '.actionbar button[title^="新建（⌘N"]',
    "open": '.actionbar button[title^="打开 xlsx"]',
    "save": '.actionbar button[title^="保存（⌘S"]',
    "saveAs": '.actionbar button[title^="另存为"]',
    "exportCsv": '.actionbar button[title="导出 CSV（当前工作表）"]',
    "recents": '.actionbar button[title="最近打开"]',
    "undo": '.actionbar .daily-undo',
    "redo": '.actionbar .daily-redo',
    # 数据处理
    "beautify": '.actionbar button[title^="一键美化表头"]',
    "filter": '.actionbar button[title^="筛选："]',
    "freeze": '.actionbar button[title="冻结行/列"]',
    "group": '.actionbar button[title^="分组："]',
    "text2num": '.actionbar button[title^="文本转数值"]',
    "sort": '.actionbar button[title="按活动列升序排序"]',
    "dateTools": '.actionbar button[title^="日期提取"]',
    "summary": '.actionbar button[title^="汇总表"]',
    "toc": '.actionbar button[title^="一键生成目录"]',
    "search": '.actionbar button[title^="查找："]',
    "sheets": '.actionbar button[title^="管理工作表"]',
    "dataTools": '.actionbar button[title^="数据工具"]',
    "chart": '.actionbar button[title^="插入图表"]',
    "chartCollection": '.actionbar button[title^="整理全部图表"]',
    "sql": '.actionbar button[title^="只读数据窗口"]',
    "native": '.native-btn',
    # 格式栏
    "formatbar": '.formatbar .fb-font',                     # 代表元素：总开关关掉整段格式区（见文件头特例说明）
    "fbFont": '.formatbar .fb-font',
    "fbStyles": '.formatbar button[title="加粗"]',
    "fbPainter": '.formatbar button[title^="格式刷"]',
    "fbTextColor": '.formatbar button[title="字体颜色"]',
    "fbBgColor": '.formatbar button[title="背景色"]',
    "fbHAlign": '.formatbar button[title^="水平对齐"]',
    "fbVAlign": '.formatbar button[title^="垂直对齐"]',
    "fbWrap": '.formatbar button[title="自动换行"]',
    "fbMerge": '.formatbar button[title^="合并 / 拆分"]',
    "fbBorder": '.formatbar button[title^="边框"]',
    "fbClear": '.formatbar button[title^="清除："]',
    "fbNumFmt": '.formatbar button[title="数字格式"]',
    "rowColSize": '.actionbar .daily-size-btn',
    # 界面与顶栏
    "ai": '.titlebar button[title^="智能助手"]',
    "meta": '.titlebar .meta-btn',
    "skills": '.titlebar button[title="技能中心"]',
    "pages": '.titlebar button[title="页面（HTML 演示）"]',
    "voice": '.siri-orb',                                    # 只判断在不在 DOM，绝不点击
    "helpBtn": '.titlebar .help-btn',
    "minimalBtn": '.titlebar .minimal-btn',
    "fullscreenBtn": '.titlebar .logo',
    "formulaBar": '.formulabar',
    "autosave": '.titlebar .autosave',
    "status": '.titlebar .status',
    "footerSum": '.footer-sum',
    "zoomCtl": '.univer-container footer section.univer-justify-end',
    "gridlineBtn": '.univer-container footer section[data-range-selector] > div.univer-gap-2',
    "navBall": '.nav-dock, .nav-ball',
    "edgeNav": '.edge-nav',
}

# 浏览器里预期「默认也不可见」的 key（桌面版专属控件）
EXPECT_ON_DEFAULT = {k: (False if k == "native" else True) for (k, _l, _s) in REGISTRY}

READY = ("!!document.querySelector('.settings-gear') && (() => { try { return !!window.__SHEETPI__.api.getActiveWorkbook(); } "
         "catch (e) { return false; } })()")
# 往当前工作表写 3 个数并选中（footerSum 的求和胶囊要有 ≥2 个数值单元格才渲染；对其他 key 无副作用）。
# 刚刷新完时引擎可能还没就绪、setValues 会静默失败，所以在页面里重试到胶囊出现为止（约最多 8 秒）
SEED = js(r"""
const seedOnce = async () => {
  try {
    const sh = api.getActiveWorkbook().getActiveSheet();
    sh.getRange(0, 0, 3, 1).setValues([[1], [2], [3]]);
    sh.setActiveRange(sh.getRange(0, 0, 3, 1));
  } catch (e) {}
  await sleep(400);
  return !!document.querySelector('.footer-sum');
};
for (let i = 0; i < 16; i++) { if (await seedOnce()) break; }
return true;
""")
# 关闭相用的快速版：只写一次数（开头的引擎未就绪由后面的重试相覆盖），不为永远不出现的胶囊白等
SEED_FAST = js(r"""
try {
  const sh = api.getActiveWorkbook().getActiveSheet();
  sh.getRange(0, 0, 3, 1).setValues([[1], [2], [3]]);
  sh.setActiveRange(sh.getRange(0, 0, 3, 1));
} catch (e) {}
await sleep(600);
return true;
""")


@probe("every_toggle")
def _(send, ev):
    sel_missing = [k for (k, _l, _s) in REGISTRY if k not in SELECTORS]
    extra_sel = [k for k in SELECTORS if k not in {x[0] for x in REGISTRY}]
    results = {}

    # 新页面标记：往每个新 document 注入 __sxFresh=true；reload 前先把当前页标成 false，
    # 就绪条件里要求 __sxFresh===true，保证检查落在【刷新后的页面】上，而不是还没导航走的旧页面
    send("Page.enable")
    send("Page.addScriptToEvaluateOnNewDocument", {"source": "window.__sxFresh = true;"})
    try:
        ev("window.__sxFresh = true; true")   # open_app 打开的当前页没有注入标记，手动补上
    except Exception:
        pass

    def jsset(feature, on):
        ev("localStorage.setItem('sheetpi.features', JSON.stringify({ %s: %s })); true"
           % (json.dumps(feature), "true" if on else "false"))

    def js_sleep(sec):
        # 表达式的值本身就是 Promise，awaitPromise 才会真的等（结尾不能拼 "; true"，否则立刻返回）
        ev("new Promise(r => setTimeout(r, %d))" % int(sec * 1000))

    import time as _time

    def reload_and_wait():
        for attempt in range(2):   # Vite 偶发重编译/他人在改文件时页面可能短暂起不来：失败就再刷一次
            try:
                ev("window.__sxFresh = false; location.reload(); true")
            except Exception:
                pass  # 导航中断连接时 evaluate 会抛错，忽略后直接轮询就绪
            deadline = _time.time() + 45
            while _time.time() < deadline:
                try:
                    if ev(READY + " && window.__sxFresh === true"):
                        js_sleep(0.5)   # 就绪后再缓一拍，等 React 完成首帧
                        return True
                except Exception:
                    pass
                js_sleep(0.3)
        return False

    def vis(sel):
        # 元素在 DOM 里且真正可见（display/visibility 都算）：zoomCtl / gridlineBtn 是 CSS 隐藏，
        # display:none 的元素 querySelector 仍能查到，必须看计算样式
        try:
            return bool(ev(r"""(() => { const el = document.querySelector(%s); if (!el) return false;
              const cs = getComputedStyle(el); return cs.display !== 'none' && cs.visibility !== 'hidden'; })()""" % json.dumps(sel)))
        except Exception:
            return False

    def poll_vis(sel, timeout):
        deadline = _time.time() + timeout
        while _time.time() < deadline:
            if vis(sel):
                return True
            js_sleep(0.3)
        return vis(sel)

    def poll_absent(sel, timeout):
        """元素一旦出现即判负；超时仍未见才通过（React 首帧就按开关状态渲染，不该出现“先渲染再移除”）"""
        deadline = _time.time() + timeout
        while _time.time() < deadline:
            if vis(sel):
                return False
            js_sleep(0.3)
        return not vis(sel)

    for (key, label, sub) in REGISTRY:
        sel = SELECTORS[key]
        expect_on = EXPECT_ON_DEFAULT[key]
        r = {"_selector": sel, "_label": label}
        if key in sel_missing:
            r.update(default_visible=False, off_hidden=False, on_shown=False)
            results[key] = r
            continue

        def seed_retry():
            for _ in range(3):
                try:
                    ev(SEED)
                    return
                except Exception:
                    js_sleep(1.0)

        # 1) 默认（等价全开）状态：元素应当可见（footerSum 要先造出 ≥2 个数值单元格的选区）
        if key == "footerSum":
            seed_retry()
            on0 = poll_vis(sel, 4.0)
        else:
            on0 = poll_vis(sel, 3.0)
        r["default_visible"] = (on0 == expect_on) if key == "native" else on0

        # 2) 只关它：元素应从页面消失
        jsset(key, False)
        if not reload_and_wait():
            r["off_hidden"] = False
            results[key] = r
            continue
        if key == "footerSum":
            try:
                ev(SEED_FAST)
            except Exception:
                pass
        r["off_hidden"] = poll_absent(sel, 2.0)

        # 3) 只开它：元素应重新出现
        jsset(key, True)
        if not reload_and_wait():
            r["on_shown"] = False
            results[key] = r
            continue
        if key == "footerSum":
            seed_retry()
            on1 = poll_vis(sel, 4.0)
        else:
            on1 = poll_vis(sel, 3.0)
        r["on_shown"] = (on1 == IS_TAURI_IN_BROWSER) if key == "native" else on1

        results[key] = r

    # 收尾：清掉本次写入的偏好，页面回到默认全开
    try:
        ev("localStorage.removeItem('sheetpi.features'); true")
    except Exception:
        pass

    return {
        "registry_total": len(REGISTRY),
        "selectors_total": len(SELECTORS),
        "selector_missing": {k: True for k in sel_missing},   # 空字典 = 全覆盖
        "selectors_not_in_registry": {k: True for k in extra_sel},
        "native_special_case_note": "native 按钮是桌面版（Tauri）专属，浏览器里默认/打开两相按“不可见”判通过；隐藏相照常断言",
        "toggles": results,
    }


@probe("settings_modal_renders")
def _(send, ev):
    """设置界面本身：功能显示页签要渲染出注册表里全部开关（含分组标题/说明/细分缩进），
    且不刷新页面、直接在设置里点开关就能即时显隐对应按钮（点完恢复默认收尾）。"""
    out = ev(js(r"""
const gear = [...document.querySelectorAll('button[title]')].find((b) => b.getAttribute('title') === '设置');
gear?.click();
await sleep(700);
const modal = document.querySelector('.settings-modal');
const items = [...(modal?.querySelectorAll('.settings-item') ?? [])];
const groupTitles = [...(modal?.querySelectorAll('.settings-group-title') ?? [])].map((el) => el.textContent.trim());
const notes = modal?.querySelectorAll('.settings-group-note')?.length ?? 0;
const subItems = modal?.querySelectorAll('.settings-item.sub')?.length ?? 0;
const checkedCount = items.filter((el) => el.querySelector('input')?.checked).length;
// 从设置界面关掉「水平对齐」：不刷新页面，按钮应立即消失（toggleFeature 直接改应用状态）
const alignLabel = items.find((el) => el.textContent.includes('水平对齐'));
alignLabel?.querySelector('input')?.click();
await sleep(500);
const alignGone = !document.querySelector('.formatbar button[title^="水平对齐"]');
// 恢复全部默认：按钮应回来，开关回到全选
const reset = [...(modal?.querySelectorAll('.settings-foot button') ?? [])].find((b) => b.textContent.includes('恢复'));
reset?.click();
await sleep(500);
const alignBack = !!document.querySelector('.formatbar button[title^="水平对齐"]');
const checkedAfterReset = items.filter((el) => el.querySelector('input')?.checked).length;
// 排法（2026-11-27 用户觉得“歪歪斜斜”之后）：细分开关跟着宿主总开关成一族——总开关单独一行，细分开关缩进在它正下方、左边一条竖线；
// 一级开关在每组里只占两列，复选框左边缘对齐；面板不横向溢出
const leftOf = (el) => Math.round(el.querySelector('input').getBoundingClientRect().left * 10) / 10;
const families = [...(modal?.querySelectorAll('.settings-family') ?? [])].map((fam) => ({
  parent: fam.querySelector(':scope > .settings-item')?.textContent.trim() ?? '',
  subs: [...fam.querySelectorAll('.settings-family-subs > .settings-item.sub')].map((el) => el.textContent.trim()),
  parentIsFirst: fam.firstElementChild?.classList.contains('settings-item') && !fam.firstElementChild?.classList.contains('sub'),
}));
const allSubs = [...(modal?.querySelectorAll('.settings-item.sub') ?? [])];
const subsOutsideFamily = allSubs.filter((el) => !el.closest('.settings-family-subs')).length;
// 每个分组里一级开关的复选框左边缘只能有两个取值（两列）
const columnLefts = [...(modal?.querySelectorAll('.settings-group') ?? [])].map((grp) => {
  const tops = [...grp.querySelectorAll('.settings-grid > .settings-item > input, .settings-grid > .settings-family > .settings-item > input')];
  return [...new Set(tops.map((i) => Math.round(i.getBoundingClientRect().left * 10) / 10))];
});
// 细分开关在它的总开关右边（缩进），在族内排成至多两列；第一列落在总开关文字起点附近（实测在起点右侧约 11 像素）
const familyIndentOk = [...(modal?.querySelectorAll('.settings-family') ?? [])].every((fam) => {
  const p = leftOf(fam.querySelector(':scope > .settings-item'));
  const subLefts = [...new Set([...fam.querySelectorAll('.settings-family-subs > .settings-item')].map(leftOf))].sort((a, b) => a - b);
  const pText = fam.querySelector(':scope > .settings-item span')?.getBoundingClientRect().left ?? 0;
  return subLefts.length >= 1 && subLefts.length <= 2 && subLefts[0] > p + 8 && subLefts[0] >= pText - 1.5 && subLefts[0] <= pText + 20;
});
const pane = modal?.querySelector('.settings-pane');
const noHScroll = !!pane && pane.scrollWidth <= pane.clientWidth + 1;
// 竖线要在弹窗关掉之前读（关掉后节点就没了）
const guideLine = !!modal?.querySelector('.settings-family-subs') && getComputedStyle(modal.querySelector('.settings-family-subs')).borderLeftWidth === '2px';
modal?.querySelector('.settings-close')?.click();
await sleep(300);
return { itemCount: items.length, groupTitles, notes, subItems, checkedCount, alignGone, alignBack, resetBtn: !!reset, checkedAfterReset,
  families, subsOutsideFamily, columnLefts, familyIndentOk, noHScroll, guideLine };
"""))
    return {
        "itemCount_matches_registry": out.get("itemCount") == len(REGISTRY),
        "allCheckedByDefault": out.get("checkedCount") == len(REGISTRY),
        "groupTitles_ok": out.get("groupTitles") == ["文件", "数据处理", "格式栏", "界面与顶栏"],
        "groupNotes_twoHierarchies": out.get("notes") == 2,
        "subItems_indented15": out.get("subItems") == 15,
        "uiToggle_hidesAlignImmediately": out.get("alignGone") is True,
        "resetBtn_present": out.get("resetBtn") is True,
        "reset_restoresAlign": out.get("alignBack") is True,
        "reset_rechecksAll": out.get("checkedAfterReset") == len(REGISTRY),
        "layout_twoFamilies": len(out.get("families") or []) == 2,
        "layout_all15SubsInsideFamily": out.get("subsOutsideFamily") == 0 and sum(len(f.get("subs", [])) for f in out.get("families") or []) == 15,
        "layout_familyParentFirst": all(f.get("parentIsFirst") for f in out.get("families") or []),
        "layout_aiFamilyHasThree": any(f.get("parent", "").startswith("智能助手按钮") and len(f.get("subs", [])) == 3 for f in out.get("families") or []),
        "layout_formatbarFamilyHas12": any(f.get("parent", "").startswith("格式栏总开关") and len(f.get("subs", [])) == 12 for f in out.get("families") or []),
        "layout_topLevelInTwoColumns": all(1 <= len(c) <= 2 for c in out.get("columnLefts") or []),
        "layout_subsIndentedUnderParent": out.get("familyIndentOk") is True,
        "layout_noHorizontalOverflow": out.get("noHScroll") is True,
        "layout_guideLineDrawn": out.get("guideLine") is True,
        "_raw": out,
    }


if __name__ == "__main__":
    results = run(PROBES)
    bad, total = failed_flags(results)
    toggles = results.get("every_toggle", {}).get("toggles", {})
    print(f"\n===== 注册表 {results.get('every_toggle', {}).get('registry_total')} 个开关，断言 {total} 项通过，{len(bad)} 项失败 =====")
    for b in bad:
        print("  ✗", b)
    # 逐开关一览（key → 选择器 → 三相结果），供报告引用
    for key, r in toggles.items():
        print(f"  {key:<14} {r.get('default_visible')!s:<5} {r.get('off_hidden')!s:<5} {r.get('on_shown')!s:<5}  {r.get('_selector')}")
    sys.exit(1 if bad else 0)
