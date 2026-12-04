#!/bin/bash
# 用 hdiutil 打 SheetPi 的 dmg（不依赖 Finder / AppleScript）。
#
# 为什么不用 tauri build --bundles dmg：那一步在 WorkBuddy 里跑不通——bundle_dmg.sh 靠 Finder 的 AppleScript
# 排版镜像窗口，这里没有“控制 Finder”的自动化权限（报 -10004）。hdiutil 是系统自带的命令行工具，
# 做出来的是标准的只读压缩镜像；代价是没有背景图和图标排版，打开后就是一个窗口里放着 SheetPi.app 和
# 一个指向 /Applications 的快捷方式——对使用者来说足够了。
#
# 用法：bash scripts/make-dmg.sh [SheetPi.app 的路径]
#   默认取 src-tauri/target-release/release/bundle/macos/SheetPi.app。
#   产物：dist-desktop/SheetPi-v<版本>-macos-arm64.dmg
set -euo pipefail
PROJ="$(cd "$(dirname "$0")/.." && pwd)"
APP="${1:-${PROJ}/src-tauri/target-release/release/bundle/macos/SheetPi.app}"
VERSION="$(python3 -c "import json;print(json.load(open('${PROJ}/src-tauri/tauri.conf.json'))['version'])")"
ARCH="$(uname -m)"                       # 这台机器是 arm64 → Apple 芯片
[ "${ARCH}" = "arm64" ] || { echo "✗ 这台机器是 ${ARCH}，这个脚本只在 Apple 芯片的 Mac 上打 arm64 包" >&2; exit 1; }
NAME="SheetPi-v${VERSION}-macos-arm64.dmg"
OUT_DIR="${PROJ}/dist-desktop"
OUT="${OUT_DIR}/${NAME}"
VOL="SheetPi"
STAGE="$(mktemp -d)"
trap 'rm -rf "${STAGE}"' EXIT

echo "== 打 ${NAME} =="
[ -d "${APP}" ] || { echo "✗ 找不到 ${APP}（先 pnpm tauri build --bundles app）" >&2; exit 1; }
[ -x "${APP}/Contents/MacOS/sheetpi" ] || { echo "✗ ${APP} 不完整" >&2; exit 1; }
echo "  来源：${APP}"
echo "  二进制架构：$(file "${APP}/Contents/MacOS/sheetpi" | grep -o -E 'arm64|x86_64' | head -1)"

# 1) 预备要放进镜像的内容：app + 一个指向“应用程序”的替身（替身要用 Finder 做，这里改用符号链接；
#    符号链接在 dmg 里同样能点，点了就在访达里打开 /Applications）
mkdir -p "${STAGE}/root"
ditto "${APP}" "${STAGE}/root/SheetPi.app"
ln -s /Applications "${STAGE}/root/Applications"
# 去掉可能带着的扩展属性（下载隔离标记之类），别人解压后不会看到多余的问号
xattr -cr "${STAGE}/root/SheetPi.app" 2>/dev/null || true

# 2) 先做一个未压缩的可读写镜像，把内容拷进去
SIZE_KB=$(( $(du -sk "${STAGE}/root" | cut -f1) * 12 / 10 + 20480 ))   # 内容的 1.2 倍 + 20MB 余量
RW="${STAGE}/rw.dmg"
hdiutil create -quiet -ov -volname "${VOL}" -srcfolder "${STAGE}/root" -fs HFS+ -size ${SIZE_KB}k -format UDRW "${RW}"
echo "  ✓ 未压缩镜像"

# 3) 校验镜像里的东西真的在
MNT="$(hdiutil attach -readonly -nobrowse -noautoopen "${RW}" | awk -F'\t' '/\/Volumes\//{print $NF}' | tail -1)"
[ -n "${MNT}" ] || { echo "✗ 挂载测试镜像失败" >&2; exit 1; }
[ -x "${MNT}/SheetPi.app/Contents/MacOS/sheetpi" ] || { hdiutil detach -quiet "${MNT}"; echo "✗ 镜像里没有 SheetPi.app" >&2; exit 1; }
[ -L "${MNT}/Applications" ] || { hdiutil detach -quiet "${MNT}"; echo "✗ 镜像里没有 Applications 快捷方式" >&2; exit 1; }
hdiutil detach -quiet "${MNT}"
echo "  ✓ 镜像内容校验通过"

# 4) 转成压缩的只读镜像（UDZO = zlib 压缩；别人下载到的就是这个）
mkdir -p "${OUT_DIR}"
rm -f "${OUT}"
hdiutil convert -quiet "${RW}" -format UDZO -imagekey zlib-level=9 -o "${OUT}"
echo "  ✓ 已输出 ${OUT}"

# 5) 最终校验：能挂载、校验和一致、体积合理
VER="$(hdiutil verify -quiet "${OUT}" 2>&1 && echo ok || echo FAIL)"
[ "${VER}" = "ok" ] || { echo "✗ 镜像校验失败" >&2; exit 1; }
MNT="$(hdiutil attach -readonly -nobrowse -noautoopen "${OUT}" | awk -F'\t' '/\/Volumes\//{print $NF}' | tail -1)"
BIN_OK="no"; [ -x "${MNT}/SheetPi.app/Contents/MacOS/sheetpi" ] && BIN_OK="yes"
PLIST_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "${MNT}/SheetPi.app/Contents/Info.plist" 2>/dev/null)"
PLIST_VER="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "${MNT}/SheetPi.app/Contents/Info.plist" 2>/dev/null)"
QUAR="no"; xattr -p com.apple.quarantine "${MNT}/SheetPi.app" >/dev/null 2>&1 && QUAR="yes"
hdiutil detach -quiet "${MNT}"
[ "${BIN_OK}" = "yes" ] || { echo "✗ 最终镜像里没有可执行文件" >&2; exit 1; }
[ "${PLIST_ID}" = "com.hz.sheetpi" ] || { echo "✗ bundle id 不对：${PLIST_ID}" >&2; exit 1; }
echo
echo "== 完成 =="
echo "  文件：${OUT}"
echo "  体积：$(du -h "${OUT}" | cut -f1)"
echo "  版本：${PLIST_VER}   架构：arm64   bundle id：${PLIST_ID}"
echo "  带下载隔离标记：${QUAR}（no = 干净）"
echo "  SHA-256：$(shasum -a 256 "${OUT}" | cut -d' ' -f1)"
echo
echo "  没有签名 / 公证：别人第一次打开会被 Gatekeeper 拦，需要右键 → 打开，或到「系统设置 → 隐私与安全性」点「仍要打开」。"
