#!/usr/bin/env python3
"""对照：dev 与生产构建下，智能侧栏的 @ / # / / 自动补全与引用解析是否一致。

背景：AgentSidebar 的 parseRefs / updateSuggest 读取 window.__SHEETPI__，
而该钩子只在 dev 构建挂载 → 生产包里 @工作表 / @工作簿 的补全和引用标签失效。

运行（sheetpi 目录下）：
    # 1) 起一个生产包静态服务（构建到临时目录，不动项目 dist/）
    pnpm exec vite build --outDir audit-tools/.work/dist-prod --emptyOutDir
    python3 -m http.server 5199 --bind 127.0.0.1 --directory audit-tools/.work/dist-prod &
    # 2) dev server（5188）保持运行，然后：
    .venv/bin/python3 audit-tools/probes/compare_refs.py http://localhost:5188/ http://127.0.0.1:5199/

每个地址各启动一个全新的静音浏览器，走同一条用户路径：拖入 CSV → 打开智能侧栏 → 输入几种引用写法。
"""
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import launch_chrome, dispose

FLOW = r"""(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const res = { url: location.origin, hasDebugHook: typeof window.__SHEETPI__ === 'object' };
  const dt = new DataTransfer();
  dt.items.add(new File(['区域,金额\n华东,100\n华南,200'], '销售数据.csv', { type: 'text/csv' }));
  window.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
  window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  await sleep(1500);
  res.tabs = [...document.querySelectorAll('.doc-tab .doc-name')].map(n => n.textContent.trim());
  document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
  await sleep(700);
  const ta = document.querySelector('.agent-inputbox textarea');
  if (!ta) { res.err = 'sidebar missing'; return res; }
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  const type = async (text) => {
    ta.focus(); set.call(ta, text); ta.dispatchEvent(new Event('input', { bubbles: true })); await sleep(350);
    return { 输入: text, 弹出补全: !!document.querySelector('.agent-suggest'),
      候选: [...document.querySelectorAll('.agent-suggest .agent-suggest-item')].map(b => b.textContent.trim()),
      引用标签: [...document.querySelectorAll('.agent-ref-chip')].map(c => c.textContent.trim()) };
  };
  res['@'] = await type('汇总 @');
  res['@销售数据'] = await type('汇总 @销售数据');
  res['@工作簿1'] = await type('看下 @工作簿1');
  res['#'] = await type('汇总 #');
  res['/'] = await type('/');
  res['/表格'] = await type('/表格');
  set.call(ta, ''); ta.dispatchEvent(new Event('input', { bubbles: true }));
  return res;
})()"""


def check(url):
    chrome, sess = launch_chrome("cmp", window_size="1280,800")
    try:
        ready = "!!document.querySelector('.doc-tab') && !!document.querySelector('.univer-container canvas')"
        if not sess.open_app(url, ready_expr=ready, require_hook=False):
            return {"url": url, "err": "页面未就绪"}
        time.sleep(1.5)
        return sess.ev(FLOW)
    finally:
        dispose(sess)


if __name__ == "__main__":
    for u in sys.argv[1:] or ["http://localhost:5188/"]:
        print(json.dumps(check(u), ensure_ascii=False, indent=1))
