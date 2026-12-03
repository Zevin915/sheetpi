#!/usr/bin/env python3
"""SheetPi 的标志：绿底、双色交叉的 X（2026-11-27，用户从五个候选里选的）。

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

# ---------- 几何与颜色（单位：母版画布上的像素） ----------
W = 1024                    # 画布
TILE = 824                  # 方块边长
INSET = (W - TILE) // 2     # 四周留白，方块居中
RADIUS = 186                # 方块圆角，约为边长的 22.6%（和系统图标一致）
C = W / 2
BAR_LEN, BAR_T = 500, 156   # X 的每一根：长、厚
GREEN_TOP, GREEN_BOTTOM = "#2CBD82", "#0C8C5A"   # 方块的渐变：上浅下深
MINT, WHITE = "#BDEED5", "#FFFFFF"               # X 的两根：浅绿在后，白色在前
SHADOW = "#064D31"                               # X 投在方块上的影子


def svg(view_box: str, size: int) -> str:
    x, y = C - BAR_LEN / 2, C - BAR_T / 2
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="{view_box}">
  <defs>
    <linearGradient id="tile-fill" x1="0" y1="0" x2="0.3" y2="1">
      <stop offset="0" stop-color="{GREEN_TOP}"/>
      <stop offset="1" stop-color="{GREEN_BOTTOM}"/>
    </linearGradient>
    <linearGradient id="tile-shine" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.28"/>
      <stop offset="0.45" stop-color="#FFFFFF" stop-opacity="0.04"/>
      <stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/>
    </linearGradient>
    <clipPath id="tile-shape">
      <rect x="{INSET}" y="{INSET}" width="{TILE}" height="{TILE}" rx="{RADIUS}"/>
    </clipPath>
    <filter id="x-shadow" x="-30%" y="-30%" width="160%" height="180%">
      <feDropShadow dx="0" dy="14" stdDeviation="14" flood-color="{SHADOW}" flood-opacity="0.3"/>
    </filter>
  </defs>
  <rect x="{INSET}" y="{INSET}" width="{TILE}" height="{TILE}" rx="{RADIUS}" fill="url(#tile-fill)"/>
  <rect width="{W}" height="{W}" fill="url(#tile-shine)" clip-path="url(#tile-shape)"/>
  <g filter="url(#x-shadow)">
    <rect x="{x:g}" y="{y:g}" width="{BAR_LEN}" height="{BAR_T}" rx="{BAR_T / 2:g}" fill="{MINT}" transform="rotate(45 {C:g} {C:g})"/>
    <rect x="{x:g}" y="{y:g}" width="{BAR_LEN}" height="{BAR_T}" rx="{BAR_T / 2:g}" fill="{WHITE}" transform="rotate(-45 {C:g} {C:g})"/>
  </g>
</svg>
'''


def render() -> None:
    """无头 Chrome 打开母版，截一张 1024×1024、背景透明的图"""
    profile = tempfile.mkdtemp(prefix="sheetpi-logo-chrome-")
    try:
        subprocess.run(
            [CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", f"--user-data-dir={profile}",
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
        subprocess.run(["pnpm", "tauri", "icon", str(PNG), "-o", str(tmp)], check=True, cwd=ROOT, capture_output=True, timeout=120)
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
    MASTER.write_text(svg(f"0 0 {W} {W}", W))
    MARK.parent.mkdir(parents=True, exist_ok=True)
    MARK.write_text(svg(f"{INSET} {INSET} {TILE} {TILE}", TILE))
    print("已写出", MASTER.relative_to(ROOT), MARK.relative_to(ROOT))
    args = sys.argv[1:]
    if "--render" in args or "--icons" in args:
        render()
    if "--icons" in args:
        make_icons()
