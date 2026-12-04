#!/bin/bash
# 把构建好的 SheetPi.app 装进 /Applications（2026-12-04）。
#
# 为什么要有这个脚本：12-04 手敲安装时出了事故——先 mv 旧的进废纸篓、再 ditto 新的，结果 ditto 失败，
# 而 mv 到 ~/.Trash 的写入被沙箱吞了（命令回显 moved 但文件没落盘）：/Applications 里没有了、构建产物也没了。
# 三条规矩：
#   1. 先装新的、确认到位，再处理旧的——任何一步失败，/Applications 里始终有一份能用的
#   2. 旧版本直接 rm（.app 包里没有用户数据；Finder 移废纸篓需要自动化权限会被拒，mv 到 ~/.Trash 会被沙箱吞写入），并回读确认
#   3. 每一步核对真实结果（文件在不在、时间对不对），不信任命令的返回码
#
# 用法：bash scripts/install-app.sh [构建出的 SheetPi.app 路径]
#       默认 src-tauri/target-release/release/bundle/macos/SheetPi.app
set -uo pipefail
PROJ="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${1:-${PROJ}/src-tauri/target-release/release/bundle/macos/SheetPi.app}"
DST="/Applications/SheetPi.app"
STAGE="/Applications/.sheetpi-staging.app"
BIN_REL="Contents/MacOS/sheetpi"

die() { echo "✗ $*" >&2; exit 1; }
bintime() { stat -f '%Sm' -t '%m-%d %H:%M' "$1/${BIN_REL}" 2>/dev/null || echo "-"; }

echo "== 安装 SheetPi =="
[ -d "${SRC}" ] || die "构建产物不存在：${SRC}（先跑 pnpm tauri build --bundles app）"
[ -x "${SRC}/${BIN_REL}" ] || die "构建产物不完整（没有 ${BIN_REL}）"
SRC_T="$(bintime "${SRC}")"
echo "构建产物：${SRC}（${SRC_T}）"

if pgrep -f "^${DST}/Contents/MacOS/sheetpi$" > /dev/null 2>&1; then
  die "SheetPi 正在运行。请先手动退出它（里面可能有没保存的表），再运行本脚本。"
fi

# 1) 先拷到 /Applications 旁边的暂存位置并校验——此时旧的那份（如果有）原封不动
echo "→ 拷贝到暂存位置"
rm -rf "${STAGE}" 2>/dev/null
ditto "${SRC}" "${STAGE}" || die "ditto 失败"
[ -x "${STAGE}/${BIN_REL}" ] || die "暂存拷贝不完整"
[ "$(bintime "${STAGE}")" = "${SRC_T}" ] || die "暂存拷贝的二进制时间对不上（$(bintime "${STAGE}") vs ${SRC_T}）"
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "${STAGE}/Contents/Info.plist" 2>/dev/null)" = "com.hz.sheetpi" ] || die "bundle id 不对"
echo "✓ 暂存拷贝完好"

# 2) 处理旧的。.app 包里没有用户数据（数据都在 ~/Library），所以直接删是安全的；
#    但顺序不能变——此时新的那份已经在暂存位置校验过，删旧的这一步失败也还有退路（暂存的留着）。
#    试过交给 Finder 移到废纸篓：需要“自动化”权限，在这个执行环境里被拒；也试过 mv 到 ~/.Trash：
#    沙箱会吞掉写入（回显成功、文件没落盘）。两条路都不可靠，所以直接 rm，并回读确认。
if [ -d "${DST}" ]; then
  OLD_T="$(bintime "${DST}")"
  echo "→ 移除旧版本（${OLD_T}）（.app 里没有用户数据）"
  rm -rf "${DST}"
  if [ -d "${DST}" ]; then
    rm -rf "${STAGE}"
    die "旧版本没能移除。/Applications 里仍是旧版本 ${OLD_T}，没有改动。"
  fi
  echo "✓ 旧版本已移除"
fi

# 3) 暂存 → 正式位置，并校验
mv "${STAGE}" "${DST}" || { echo "✗ mv 到 ${DST} 失败；暂存拷贝在 ${STAGE}" >&2; exit 1; }
[ -x "${DST}/${BIN_REL}" ] || die "安装后找不到 ${DST}/${BIN_REL}"
[ "$(bintime "${DST}")" = "${SRC_T}" ] || die "安装后的二进制时间对不上"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "${DST}" 2>/dev/null
echo "✓ 已安装：${DST}（$(bintime "${DST}")）"

# 4) 构建目录里那份移走，系统里只留一份（移不走也不算失败——只是 Spotlight 可能搜出两个）
if rm -rf "${SRC}" 2>/dev/null; then echo "✓ 构建目录里的副本已清理（系统里只留 /Applications 这一份）"; else echo "· 构建目录里的副本没清理掉（${SRC}），可以手动删"; fi
echo
echo "下一步：如果这是从 SheetX 改名后第一次装，先跑  bash scripts/migrate-app-data.sh  再打开 SheetPi。"
