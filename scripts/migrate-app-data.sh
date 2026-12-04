#!/bin/bash
# 品牌改名（SheetX → SheetPi）后的系统层数据迁移：bundle id 从 com.hz.sheetx 变成 com.hz.sheetpi，
# macOS 的 WebView 数据目录跟着 bundle id 走，所以 Key、对话历史、技能、偏好“看起来”全没了——其实都还在旧目录里。
# 这个脚本把三个目录拷到新名字下（新目录已有数据时不覆盖），旧目录不删。
#
# 用法（装好新版 SheetPi.app 之后、第一次打开它之前）：
#   bash scripts/migrate-app-data.sh            # 真正执行
#   bash scripts/migrate-app-data.sh --dry-run  # 只看会做什么
#
# 拷完后第一次启动：应用内的 src/storageMigrate.ts 再把 localStorage 键和 IndexedDB 库名从 sheetx.* 搬到 sheetpi.*。
set -euo pipefail
# 已安装的 SheetPi 必须先退出，否则它占着数据文件
if pgrep -f "^/Applications/SheetPi.app/Contents/MacOS/sheetpi$" > /dev/null 2>&1; then echo "请先退出 SheetPi 再迁移（它正开着会占着数据文件）"; exit 1; fi
# 两套目录名都要迁（2026-12-04 实测）：
#   ~/Library/WebKit/<bundle id>      只有 IndexedDB
#   ~/Library/WebKit/<二进制名>       真正的 localStorage + IndexedDB + origin ← Key、对话、技能都在这里
# 第一版脚本只迁了带前缀的那套，漏了真正存数据的目录。
OLD="com.hz.sheetx"; NEW="com.hz.sheetpi"
OLDBIN="sheetx"; NEWBIN="sheetpi"
DIRS=("$HOME/Library/WebKit/$OLDBIN" "$HOME/Library/WebKit/$OLD" "$HOME/Library/Caches/$OLDBIN" "$HOME/Library/Caches/$OLD")
PLIST="$HOME/Library/Preferences/$OLD.plist"
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1

echo "== SheetX → SheetPi 应用数据迁移 =="
found=0
for d in "${DIRS[@]}"; do
  [ -d "$d" ] || continue
  found=1
  base="$(basename "$d")"; [ "$base" = "$OLDBIN" ] && base="$NEWBIN" || base="${base/$OLD/$NEW}"
  nd="$(dirname "$d")/$base"
  if [ -d "$nd" ] && [ -n "$(ls -A "$nd" 2>/dev/null)" ]; then echo "跳过（新目录已有数据）：$nd"; continue; fi
  sz=$(du -sh "$d" 2>/dev/null | cut -f1); echo "拷贝 $d ($sz) → $nd"
  [ $DRY = 1 ] && continue
  mkdir -p "$(dirname "$nd")" && cp -R "$d" "$nd"
done
if [ -f "$PLIST" ]; then
  found=1; npl="${PLIST/$OLD/$NEW}"
  if [ -f "$npl" ]; then echo "跳过（已存在）：$npl"; else
    echo "拷贝 $PLIST → $npl"; [ $DRY = 1 ] || cp "$PLIST" "$npl"; fi
fi
[ $found = 0 ] && { echo "没有找到旧数据（$OLD）：这台机器没装过旧版，或已经迁移过。"; exit 0; }
[ $DRY = 1 ] && echo "（预演，没有改动任何文件）" || echo "完成。旧目录保留未删；确认新版里 Key、对话、技能都在之后可以手动删掉 $HOME/Library/WebKit/$OLD 。"
