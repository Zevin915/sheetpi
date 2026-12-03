#!/usr/bin/env python3
"""第 8 轮探针 · 真实导入路径的文件在深色主题下是否可读。

运行（在 sheetpi 目录下；需要 dev server 已启动）：
    .venv/bin/python3 audit-tools/probes/probe_round8.py              # 全部
    .venv/bin/python3 audit-tools/probes/probe_round8.py W01_dark_readability_imported_file   # 只跑指定探针

说明：
- 探针通过 dev 构建才有的 window.__SHEETPI__ 钩子驱动应用；生产包上不能跑。
- 多数探针会 loadSnapshot 新开标签页（每次 +1 个标签），属正常现象。
- 某些探针用 S.agentMock 注入假模型，不调用真实 API、不消耗额度。
- 结果写入 audit-tools/.work/out/probe_round8/results.json；审计当时的输出见 audit-tools/evidence/results/。
"""
import base64, os, sys, time, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run, js, WORK
SHOTS = WORK / "shots"          # UI 截图输出目录
SHOTS.mkdir(parents=True, exist_ok=True)

def w01(send, ev):
    ev(js(r"""
const b64 = window.__INPUT_B64__; const bin = atob(b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
const snap = await S.xlsxToSnapshot(bytes.buffer);
await S.loadSnapshot(snap, 'input.xlsx', null); await sleep(1200);
const sh = api.getActiveWorkbook().getActiveSheet();
sh.setActiveRange(sh.getRange(5, 5)); await sleep(500);
return true;
"""))
    def shot(name):
        open(f"{SHOTS}/{name}.png", "wb").write(base64.b64decode(send("Page.captureScreenshot", {"format": "png"})["data"]))
    def theme(key):
        ev("document.querySelector('button.settings-gear')?.click(); true"); time.sleep(0.5)
        ev("[...document.querySelectorAll('.settings-tab')].find(b => b.textContent === '外观')?.click(); true"); time.sleep(0.3)
        ev(f"[...document.querySelectorAll('.theme-opt')].find(b => b.textContent.includes('{key}'))?.click(); true"); time.sleep(0.3)
        ev("document.querySelector('.settings-close')?.click(); true"); time.sleep(1.2)
    shot("31_light_imported")
    theme('深色'); shot("32_dark_imported")
    info = ev(js("const sh = api.getActiveWorkbook().getActiveSheet(); const st = sh.getRange('A2').getCellStyle?.() ?? {}; return { A2style: { color: st.color, ff: st.ff, fs: st.fs }, A2display: sh.getRange('A2').getDisplayValue() };"))
    theme('浅色')
    return info

PROBES["W01_dark_readability_imported_file"] = w01

if __name__ == "__main__":
    run(PROBES)
