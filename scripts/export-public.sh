#!/bin/bash
# 从内部仓库导出“可以公开”的那部分，建成一个干净的公开仓库（单一初始提交，不带内部历史）。
#
# 为什么另建而不是直接 push：内部仓库里有设计草稿、审计报告、交接文档、运行证据（日志 / 截图）、
# 早期原型，这些是过程产物；而且历史里有本机路径、内部探针输出。公开仓库只放成品。
#
# 用法：bash scripts/export-public.sh <目标目录>
#   目标目录必须是空的或不存在的。导出后在那里 git init + 首次提交，不 push（push 由人来做）。
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
DST="${1:?用法：bash scripts/export-public.sh <目标目录>}"
if [ -e "${DST}" ] && [ -n "$(ls -A "${DST}" 2>/dev/null)" ]; then echo "✗ 目标目录非空：${DST}" >&2; exit 1; fi
mkdir -p "${DST}"

# ---- 公开的路径（相对仓库根）----
INCLUDE=(
  src
  src-tauri                 # Rust 源码、Tauri 配置、图标；Cargo.lock 也公开，便于别人复现构建
  scripts                   # 构建 / 测试 / 工具脚本（见下面的例外）
  public
  index.html package.json pnpm-lock.yaml pnpm-workspace.yaml
  tsconfig.json tsconfig.node.json vite.config.ts
  audit-tools/probes audit-tools/node audit-tools/schema audit-tools/.gitignore
  .vscode
)
# ---- INCLUDE 里的例外 ----
EXCLUDE=(
  scripts/perf              # 压测脚本（内部用）
  scripts/export-public.sh  # 这个脚本自己（内部工具）
  scripts/shot.py           # 早期原型的截图脚本（原型不公开）
  public/test-assets        # 压测用的 Excel 样本（60MB，探针在本地自己生成；公开仓库不需要）
  audit-tools/README.md     # 内部文档：引用不公开的审计报告、写的是内部工作方式
)

cd "${SRC}"
echo "== 导出 =="
for p in "${INCLUDE[@]}"; do
  [ -e "${p}" ] || { echo "  跳过（不存在）：${p}"; continue; }
  mkdir -p "${DST}/$(dirname "${p}")"
  if [ -d "${p}" ]; then
    (cd "${SRC}" && tar -cf - --exclude='__pycache__' --exclude='.DS_Store' --exclude='target' --exclude='target-release' --exclude='gen' "${p}") | (cd "${DST}" && tar -xf -)
  else
    cp "${p}" "${DST}/${p}"
  fi
  echo "  ✓ ${p}"
done
for p in "${EXCLUDE[@]}"; do rm -rf "${DST}/${p}"; echo "  − ${p}（不公开）"; done

# src-tauri/gen 是 Tauri 生成的移动端工程，内部仓库本来就忽略它
rm -rf "${DST}/src-tauri/gen"
# 公开仓库自己的 .gitignore（内部那份带 target-release 等规则，照搬）
cp "${SRC}/.gitignore" "${DST}/.gitignore"

echo
echo "== 检查 =="
bad=0
# 1) 任何本机绝对路径（隐私）
n=$( { grep -rIl '/Users/hz' "${DST}" 2>/dev/null || true; } | wc -l | tr -d ' ')
[ "${n}" = "0" ] || { echo "  ⚠ 有 ${n} 个文件含 /Users/hz 路径："; grep -rIl '/Users/hz' "${DST}" | sed "s|${DST}/||" | head -8; bad=1; }
# 2) 密钥形态
n=$( { grep -rIlE 'sk-[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|ghp_[A-Za-z0-9]{30,}' "${DST}" 2>/dev/null || true; } | wc -l | tr -d ' ')
[ "${n}" = "0" ] || { echo "  ✗ 有 ${n} 个文件含疑似密钥"; { grep -rIlE 'sk-[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|ghp_[A-Za-z0-9]{30,}' "${DST}" || true; } | sed "s|${DST}/||"; bad=1; }
# 3) 过程文档不该出现在这里
for f in DESIGN-SPEC.md AI能力设计.md 下一步计划.md 待做功能清单.md 进度记录.md 交接文档-2026-11-30.md 独立审计报告-2026-11-23.md DeepSeek-API调研.md; do
  [ -e "${DST}/${f}" ] && { echo "  ✗ 过程文档被导出了：${f}"; bad=1; }
done
[ -d "${DST}/audit-tools/evidence" ] && { echo "  ✗ 运行证据被导出了"; bad=1; }
[ -d "${DST}/prototype" ] && { echo "  ✗ 早期原型被导出了"; bad=1; }
[ -d "${DST}/temp" ] && { echo "  ✗ temp 被导出了"; bad=1; }
# 4) 体积与文件数
echo "  体积：$(du -sh "${DST}" | cut -f1)，文件：$(find "${DST}" -type f | wc -l | tr -d ' ')"
big=$( { find "${DST}" -type f -size +2M 2>/dev/null || true; } | sed "s|${DST}/||")
[ -z "${big}" ] && echo "  ✓ 没有超过 2MB 的单文件" || { echo "  ⚠ 超过 2MB 的文件：${big}"; }
[ "${bad}" = "0" ] && echo "  ✓ 检查通过" || { echo "✗ 检查未通过，先处理上面的项再提交" >&2; exit 1; }
echo
echo "下一步：cd ${DST} && 写 README / LICENSE，然后 git init && git add -A && git commit"
