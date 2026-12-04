#!/usr/bin/env python3
"""【已退役 · 2026-12-04】保留只为解释历史证据里的 `e2e_muted*.txt` 是怎么来的。不要再运行。

现在 scripts/e2e.py 原件自带静音（进程级 --mute-audio + 页面加载前拦截音频 API），直接跑原件即可：
    .venv/bin/python3 scripts/e2e.py
这样 8 个语音用例也被覆盖到（333 项），而旧做法是把它们整块删掉、只跑 325 项。
需要确认静音没被改坏：.venv/bin/python3 audit-tools/probes/mute_selfcheck.py

---- 以下是退役前的说明 ----
由项目的 scripts/e2e.py 生成“静音 + 去掉语音用例”的副本。

为什么需要：scripts/e2e.py 里有一批语音用例，会打开语音助手面板——进入语音模式会播放提示音并
朗读“我在，请说。”。在安静环境（办公室、深夜、会议中）不能直接跑原件。

做法（自动识别，不依赖行号；e2e.py 以后增删用例仍然适用）：
  1. 删除“会打开语音助手面板”的用例块：含 `打开语音助手` / `切换到语音助手` 的行所在的块
     （块 = 以 4 空格缩进的 `# …` 注释开头，到下一个块头为止）。
  2. Chrome 启动参数加 --mute-audio。
  3. 页面加载前注入音频拦截（speechSynthesis.speak / AudioContext.createOscillator / 媒体播放）作为双保险。

运行（sheetpi 目录下）：
    python3 audit-tools/probes/make_e2e_muted.py
    .venv/bin/python3 audit-tools/.work/e2e_muted.py          # 需要 dev server 在运行
输出副本：audit-tools/.work/e2e_muted.py（生成物，不进版本库）。
"""
import ast, os, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent       # audit-tools
PROJ = ROOT.parent                                  # sheetpi
SRC = PROJ / "scripts" / "e2e.py"
OUT = ROOT / ".work" / "e2e_muted.py"

VOICE_MARKERS = ("打开语音助手", "切换到语音助手")
AUDIO_STUB = ('    send("Page.addScriptToEvaluateOnNewDocument", {"source": "(() => { try { '
              'if (window.speechSynthesis) { window.speechSynthesis.speak = () => {}; } '
              'const AC = window.AudioContext || window.webkitAudioContext; '
              'if (AC) { const o = AC.prototype.createOscillator; '
              'AC.prototype.createOscillator = function () { const n = o.call(this); n.start = () => {}; n.stop = () => {}; return n; }; } '
              'HTMLMediaElement.prototype.play = function () { return Promise.resolve(); }; '
              '} catch (e) {} })();"})\n')


def main():
    sys.exit("make_e2e_muted.py 已退役（2026-12-04）：scripts/e2e.py 原件自带静音，请直接运行 .venv/bin/python3 scripts/e2e.py")
    lines = SRC.read_text(encoding="utf-8").split("\n")
    header = re.compile(r"^    # ")
    heads = [i for i, l in enumerate(lines) if header.match(l)]

    def block_of(i):
        prev = [x for x in heads if x <= i]
        if not prev:
            return None
        start = prev[-1]
        end = min([x for x in heads if x > i], default=len(lines))
        return start, end

    drop, dropped_titles = set(), []
    for i, line in enumerate(lines):
        if any(m in line for m in VOICE_MARKERS):
            b = block_of(i)
            if b and not (set(range(b[0], b[1])) & drop):
                dropped_titles.append(lines[b[0]].strip())
            if b:
                drop.update(range(b[0], b[1]))

    kept = [l for i, l in enumerate(lines) if i not in drop]
    text = "\n".join(kept)

    before = SRC.read_text(encoding="utf-8").count("check(")
    removed_checks = sum(lines[i].count("check(") for i in drop)
    removed_voice_markers = sum(lines[i].count(m) for i in drop for m in VOICE_MARKERS)

    gpu = '"--disable-gpu",'
    if '"--mute-audio"' not in text:
        assert gpu in text, "没找到 Chrome 启动参数里的 --disable-gpu，e2e.py 结构变了，需要人工调整"
        text = text.replace(gpu, gpu + ' "--mute-audio", "--autoplay-policy=user-gesture-required",', 1)
    enable = '    send("Page.enable")\n'
    if "addScriptToEvaluateOnNewDocument" not in text:
        assert enable in text, "没找到 send(\"Page.enable\")，e2e.py 结构变了，需要人工调整"
        text = text.replace(enable, enable + AUDIO_STUB, 1)

    ast.parse(text)                                   # 生成的副本必须是合法 Python
    left = sum(text.count(m) for m in VOICE_MARKERS)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(text, encoding="utf-8")

    print(f"源文件: {SRC}")
    print(f"输出:   {OUT}")
    print(f"删除 {len(dropped_titles)} 个语音用例块（{removed_checks} 项断言，占原 {before} 处 check 调用点）:")
    for t in dropped_titles:
        print("   ", t)
    print(f"副本里残留的语音面板调用: {left} 处；音频拦截: {'已注入' if 'addScriptToEvaluateOnNewDocument' in text else '未注入'}；--mute-audio: {'已加' if '--mute-audio' in text else '未加'}")
    if left:
        print("⚠ 仍有语音面板调用残留在未识别的块里，请人工检查后再运行。")
        sys.exit(1)
    print(f"运行: .venv/bin/python3 {OUT.relative_to(PROJ)}")


if __name__ == "__main__":
    main()
