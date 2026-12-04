#!/usr/bin/env python3
"""双语全覆盖扫一遍：英文模式下把主要界面逐个打开，统计残留中文（排除单元格内容与字体名）。

全程静音。运行的每一步失败都记下来，不中途退出——一次看全所有问题。
运行：.venv/bin/python3 audit-tools/probes/bilingual_sweep.py
"""
import json, re, sys
from pathlib import Path
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE))
import harness

CJK = re.compile(r"[\u4e00-\u9fff]")
ALLOW = ["微软雅黑","宋体","黑体","仿宋","楷体","等线","新宋体","幼圆","中文","简体中文","繁体中文",
         "中文（中国大陆）","中文（中国台湾）","中文（中国香港）","中国大陆","中国台湾","中国香港","台湾","美嘉","普通话","粤語","國語","臺灣","香港","粤语","國語","婷婷","晓晓","云希","云扬","慧慧","晓辰"]
def clean(t):
    for a in ALLOW: t = t.replace(a, "")
    return t

# 每个 case：名字 + 打开后取哪块文字
CASES = [
 ("主界面", r"""
  (async () => { await new Promise(r=>setTimeout(r,800));
    return document.body.innerText.slice(0, 4000); })()
 """),
 ("文件菜单", r"""
  (async () => { const s=ms=>new Promise(r=>setTimeout(r,ms));
    const b=[...document.querySelectorAll("button")].find(x=>/新建 \(|New \(/.test(x.title||""));
    if(!b) return "NOBTN"; b.click(); await s(500);
    const m=[...document.querySelectorAll("[role=menu], .menu, .dropdown")].map(e=>e.innerText).join("\n");
    document.body.click(); await s(200); return m; })()
 """),
 ("设置-功能显示", r"""
  (async () => { const s=ms=>new Promise(r=>setTimeout(r,ms));
    const g=[...document.querySelectorAll("button")].find(b=>/设置|Settings/.test(b.title||"")); g.click(); await s(500);
    const t=[...document.querySelectorAll(".settings-tab")].find(b=>/功能显示|Features/.test(b.textContent)); t.click(); await s(300);
    const x=document.querySelector(".settings-pane")?.innerText||""; document.querySelector(".settings-close")?.click(); await s(200); return x; })()
 """),
 ("设置-智能", r"""
  (async () => { const s=ms=>new Promise(r=>setTimeout(r,ms));
    const g=[...document.querySelectorAll("button")].find(b=>/设置|Settings/.test(b.title||"")); g.click(); await s(500);
    const t=[...document.querySelectorAll(".settings-tab")].find(b=>/智能|Assistant/.test(b.textContent)); t.click(); await s(300);
    const x=document.querySelector(".settings-pane")?.innerText||""; document.querySelector(".settings-close")?.click(); await s(200); return x; })()
 """),
 ("帮助中心", r"""
  (async () => { const s=ms=>new Promise(r=>setTimeout(r,ms));
    const b=[...document.querySelectorAll("button")].find(x=>/帮助中心|Help Center/.test(x.title||"")); if(!b) return "NOBTN";
    b.click(); await s(600); const x=document.querySelector(".modal")?.innerText||""; document.querySelector(".modal-mask")?.click(); await s(200); return x; })()
 """),
 ("AI 侧栏", r"""
  (async () => { const s=ms=>new Promise(r=>setTimeout(r,ms));
    document.dispatchEvent(new KeyboardEvent("keydown",{key:"j",metaKey:true,bubbles:true}));
    await s(1200);
    const x=document.querySelector(".agent-sidebar")?.innerText||"NOPANEL"; return x; })()
 """),
 ("查找面板", r"""
  (async () => { const s=ms=>new Promise(r=>setTimeout(r,ms));
    document.dispatchEvent(new KeyboardEvent("keydown",{key:"f",metaKey:true,bubbles:true})); await s(500);
    const x=document.querySelector(".find-bar, .modal")?.innerText||"NOPANEL"; return x; })()
 """),
]

def run(name, js):
    chrome, sess = harness.launch_chrome(prefix="sweep")
    try:
        sess.send("Page.enable")
        sess.send("Page.addScriptToEvaluateOnNewDocument", {"source": harness.AUDIO_STUB})
        sess.send("Page.addScriptToEvaluateOnNewDocument", {"source": 'localStorage.setItem("sheetpi.ui.lang","en-US");'})
        sess.send("Page.navigate", {"url": harness.URL})
        if not sess.open_app(): return {"ok": False, "reason": "页面未就绪"}
        txt = sess.ev(js) or ""
        if txt == "NOBTN": return {"ok": False, "reason": "找不到入口按钮"}
        if txt == "NOPANEL": return {"ok": False, "reason": "面板未打开"}
        c = clean(txt)
        hits = CJK.findall(c)
        return {"ok": True, "hits": len(hits), "frag": "".join(hits[:30]), "sample": c[:180]}
    except Exception as e:
        return {"ok": False, "reason": str(e)[:120]}
    finally:
        harness.dispose(sess)

bad = []
for name, js in CASES:
    r = run(name, js)
    if not r.get("ok"):
        print(f"⚠ {name}: {r.get('reason')}"); continue
    flag = "✗" if r["hits"] else "✓"
    print(f"{flag} {name}: 残留中文 {r['hits']} 处 {r['frag'][:40]}")
    if r["hits"]: bad.append((name, r["frag"]))
print(f"\n===== 英文模式扫描：{len(CASES)} 个界面，{len(bad)} 个有残留 =====")
for n, f in bad: print(f"  {n}: {f[:60]}")
sys.exit(1 if bad else 0)
