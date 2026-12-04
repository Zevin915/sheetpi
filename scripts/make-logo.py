#!/usr/bin/env python3
"""SheetPi 的标志：与官网同一套「绿圆角方块 + 白色 π + 极淡表格线」。

图形只在这个文件里定义，要改就改下面的参数再重新生成，不要手改生成物：
  src-tauri/icons/logo.svg          应用图标母版：1024 画布，824 的圆角方块居中（macOS 图标规范，四周留 100）
  src/assets/logo-mark.svg          同一个图形、方块占满画布：浏览器标签页图标、标题栏左上角的标志
  src-tauri/icons/logo-1024.png     母版渲染成的位图，全套图标的输入
  src-tauri/icons/ 里的其余文件     由 `pnpm tauri icon` 生成：macOS 用 icon.icns，Windows 用 icon.ico

用法（在项目根目录）：
  python3 scripts/make-logo.py            只写两个 SVG
  python3 scripts/make-logo.py --render   再渲染 logo-1024.png（需要本机装有 Google Chrome）
  python3 scripts/make-logo.py --icons    再生成全套图标，替换 src-tauri/icons 里原有的那些文件
"""
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
ICONS = ROOT / "src-tauri" / "icons"
MASTER = ICONS / "logo.svg"
MARK = ROOT / "src" / "assets" / "logo-mark.svg"
PNG = ICONS / "logo-1024.png"
CHROME = os.environ.get("SHEETPI_CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")

# ---------- 官网同款图形（画布 1024 满幅；母版整体缩到 824 并居中留白 100） ----------
W = 1024                                    # 图形内部画布
TILE = 824                                  # 母版方块边长（macOS 规范）
INSET = (W - TILE) // 2                     # 四周留白 100
RADIUS = 224                                # 方块圆角（满幅时）
GREEN_TOP, GREEN_BOTTOM = "#2CBD82", "#0A7A52"
GRID_OPACITY, GRID_W = "0.18", 10
WHITE = "#FFFFFF"


def art() -> str:
    """官网 logo.svg 的图形本体，坐标基于 1024×1024 满幅画布。"""
    bars = "".join(f'<rect x="{x}" y="280" width="196" height="128" rx="48"/>'
                   for x in (208, 414, 620))
    legs = "".join(f'<rect x="{x}" y="280" width="112" height="448" rx="52"/>'
                   for x in (270, 644))
    return f'''  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="0.2" y2="1">
      <stop offset="0" stop-color="{GREEN_TOP}"/>
      <stop offset="1" stop-color="{GREEN_BOTTOM}"/>
    </linearGradient>
    <clipPath id="tile-clip"><rect width="{W}" height="{W}" rx="{RADIUS}"/></clipPath>
  </defs>
  <rect width="{W}" height="{W}" rx="{RADIUS}" fill="url(#tile)"/>
  <g stroke="{WHITE}" stroke-opacity="{GRID_OPACITY}" stroke-width="{GRID_W}" fill="none" clip-path="url(#tile-clip)">
    <path d="M256 0V1024M512 0V1024M768 0V1024M0 256H1024M0 512H1024M0 768H1024"/>
  </g>
  <g fill="{WHITE}">{bars}{legs}</g>'''


def svg(view_box: str, size: int, transform: str) -> str:
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="{view_box}" role="img" aria-label="SheetPi 标志">
<g transform="{transform}">
{art()}
</g>
</svg>
'''


def render() -> None:
    """无头 Chrome 打开母版，截一张 1024×1024、背景透明的图"""
    profile = tempfile.mkdtemp(prefix="sheetpi-logo-chrome-")
    try:
        subprocess.run(
            [CHROME, "--headless=new", "--no-sandbox", "--disable-gpu", "--mute-audio", "--hide-scrollbars", "--no-first-run", f"--user-data-dir={profile}",
             f"--window-size={W},{W}", "--default-background-color=00000000",
             f"--screenshot={PNG}", MASTER.as_uri()],
            check=True, capture_output=True, timeout=120,
        )
    finally:
        shutil.rmtree(profile, ignore_errors=True)
    print("已渲染", PNG.relative_to(ROOT))


def make_icons() -> None:
    """`pnpm tauri icon` 会连带生成 ios / android 目录（这个项目用不到），所以先生成到临时目录，再只拷原有的文件名"""
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="sheetpi-icons-"))
    try:
        subprocess.run(["pnpm", "tauri", "icon", str(PNG), "-o", str(tmp)], check=True, cwd=ROOT, capture_output=True, timeout=180)
        copied = 0
        for f in sorted(ICONS.iterdir()):
            src = tmp / f.name
            if f.is_file() and f.suffix.lower() in (".png", ".icns", ".ico") and src.is_file():
                shutil.copyfile(src, f)
                copied += 1
        print(f"已更新 {copied} 个图标文件")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    scale = TILE / W
    MASTER.write_text(svg(f"0 0 {W} {W}", W, f"translate({INSET} {INSET}) scale({scale:.9f})"), encoding="utf-8")
    MARK.parent.mkdir(parents=True, exist_ok=True)
    MARK.write_text(svg(f"0 0 {TILE} {TILE}", TILE, f"scale({scale:.9f})"), encoding="utf-8")
    print("已写出", MASTER.relative_to(ROOT), MARK.relative_to(ROOT))
    args = sys.argv[1:]
    if "--render" in args or "--icons" in args:
        render()
    if "--icons" in args:
        make_icons()
