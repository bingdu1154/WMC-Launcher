#!/usr/bin/env bash
# =============================================================================
# WMC 1.0.6 发布脚本
# -----------------------------------------------------------------------------
# 用法（在项目根目录）：
#   bash tools/publish-1.0.6.sh
#
# 前置条件：本机 git 已经能推送 GitHub（HTTPS 需要 token / 或已装 gh 并登录）。
# 我这边没有推送凭据，所以只准备了产物，**没有真的发出去**。
#
# 它做四件事：
#   1) 推送到 GitHub main，并打 tag v1.0.6
#   2) 用 gh 创建 Release 并上传 3 个文件
#   3) 如果没装 gh，则打印需要手动上传的文件清单
# =============================================================================
set -e

cd "$(dirname "$0")/.."

VERSION="1.0.6"
TAG="v${VERSION}"
SETUP="dist/WMC-Setup-${VERSION}.exe"
PORTABLE="dist/WMC-Portable-${VERSION}.zip"
SOURCE="dist/WMC-Launcher-${VERSION}-源码.zip"

echo "[1/4] 检查产物"
for f in "$SETUP" "$PORTABLE" "$SOURCE"; do
  if [ ! -f "$f" ]; then echo "❌ 缺少 $f"; exit 1; fi
  printf '  ✓ %s  %s\n' "$f" "$(du -h "$f" | cut -f1)"
done

echo "[2/4] 上传前自检（防密钥泄漏）"
node tools/check-publish.js | tail -3

echo "[3/4] 推送代码与 tag"
git push origin HEAD:main
git tag -f "$TAG"
git push -f origin "$TAG"

echo "[4/4] 创建 Release"
if command -v gh >/dev/null 2>&1; then
  gh release create "$TAG" \
    --title "WMC ${VERSION}" \
    --notes-file "docs/RELEASE-${VERSION}.md" \
    "$SETUP" "$PORTABLE" "$SOURCE"
  echo "✅ 已发布 https://github.com/bingdu1154/WMC-Launcher/releases/tag/${TAG}"
else
  echo "⚠ 本机没有 gh，Release 需要手动建："
  echo "   1) 打开 https://github.com/bingdu1154/WMC-Launcher/releases/new"
  echo "   2) Tag 填 ${TAG}（必须这个格式，检测更新靠它比较版本）"
  echo "   3) 上传这三个文件："
  echo "        $SETUP"
  echo "        $PORTABLE"
  echo "        $SOURCE"
  echo "   4) 说明粘贴 docs/RELEASE-${VERSION}.md 的内容"
fi
