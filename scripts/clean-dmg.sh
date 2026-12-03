#!/bin/bash
# 安装镜像“收拾干净”：去掉打包工具放进去的卷图标文件（.VolumeIcon.icns）。
#
# 它本来是隐藏文件，但访达开了“显示隐藏文件”（Shift+Cmd+.）时，镜像窗口里会多出一个灰色的图标，
# 看着像多装了一个东西。代价：挂载后的磁盘在访达里显示通用的白色磁盘图标，不再显示 SheetPi 的图标
# （镜像窗口里 SheetPi.app 自己的图标不受影响）。
#
# 做法：只读镜像 → 转成可写的 → 挂载 → 删掉卷图标文件和“这个卷有自定义图标”的标记 → 推出 → 转回压缩的只读镜像。
# 窗口布局（.DS_Store）和“应用程序”快捷方式原样保留，应用本身不动。
#
# 用法：scripts/clean-dmg.sh <打出来的镜像> <输出镜像>
#   例：scripts/clean-dmg.sh src-tauri/target/release/bundle/dmg/SheetPi_0.1.0_aarch64.dmg \
#                           dist-desktop/SheetPi-v0.1.0-macOS-arm64.dmg
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "用法：$0 <打出来的镜像> <输出镜像>" >&2
  exit 2
fi
IN="$1"
OUT="$2"
[ -f "$IN" ] || { echo "找不到镜像：$IN" >&2; exit 2; }

TMP="$(mktemp -d /tmp/sheetpi-dmg.XXXXXX)"
MNT="$TMP/mnt"
cleanup() {
  hdiutil detach "$MNT" -quiet 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

hdiutil convert "$IN" -format UDRW -o "$TMP/rw.dmg" -quiet
mkdir -p "$MNT"
hdiutil attach "$TMP/rw.dmg" -mountpoint "$MNT" -nobrowse -quiet
if [ -f "$MNT/.VolumeIcon.icns" ]; then
  rm -f "$MNT/.VolumeIcon.icns"
  # 卷根目录上的这个标记表示“这个卷有自定义图标”；文件删了，标记也要清掉
  xattr -d com.apple.FinderInfo "$MNT" 2>/dev/null || true
  echo "已去掉卷图标文件"
else
  echo "镜像里没有卷图标文件，不用处理"
fi
hdiutil detach "$MNT" -quiet
rm -f "$OUT"
hdiutil convert "$TMP/rw.dmg" -format UDZO -o "$OUT" -quiet
echo "已生成 ${OUT}（$(du -h "$OUT" | cut -f1)）"
