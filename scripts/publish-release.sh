#!/usr/bin/env bash
set -euo pipefail

# 一键发版脚本：
#   bash scripts/publish-release.sh <版本号> [构建号] [更新说明]
# 示例：
#   bash scripts/publish-release.sh 1.0.1 2 "新增 GitHub Releases 自动更新与 macOS 免沙盒一键替换重启"

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="$ROOT_DIR/packages/app"
PUBSPEC="$APP_DIR/pubspec.yaml"
OUT_DIR="$ROOT_DIR/release-artifacts"
REPO="${FM_GITHUB_REPO:-88slash/fuck-music}"

if [[ $# -lt 1 ]]; then
  echo "用法: bash scripts/publish-release.sh <version> [buildNumber] [notes]" >&2
  echo "示例: bash scripts/publish-release.sh 1.0.1 2 \"优化性能并新增自动更新\"" >&2
  exit 1
fi

VERSION="${1#v}"
CURRENT_LINE="$(grep -E '^version:' "$PUBSPEC" | head -n 1 | awk '{print $2}' | tr -d '\r')"
CURRENT_BUILD="${CURRENT_LINE#*+}"
if [[ "$CURRENT_BUILD" == "$CURRENT_LINE" || ! "$CURRENT_BUILD" =~ ^[0-9]+$ ]]; then
  CURRENT_BUILD="1"
fi

if [[ $# -ge 2 && -n "$2" ]]; then
  BUILD_NUM="$2"
else
  BUILD_NUM="$((CURRENT_BUILD + 1))"
fi

NOTES="${3:-Fuck Music v${VERSION} 更新发布}"
FORCE_UPDATE="${FM_FORCE_UPDATE:-false}"
TAG="v${VERSION}"

echo "=========================================="
echo "🚀 Fuck Music 自动更新发版流水线"
echo "目标仓库: $REPO"
echo "发布版本: $TAG (Build $BUILD_NUM)"
echo "=========================================="

# 1. 更新 pubspec.yaml 版本号
python3 - "$PUBSPEC" "$VERSION" "$BUILD_NUM" <<'PY'
import re, sys
path, ver, build = sys.argv[1], sys.argv[2], sys.argv[3]
text = open(path, 'r', encoding='utf-8').read()
updated, count = re.subn(r'^version:\s*.*$', f'version: {ver}+{build}', text, count=1, flags=re.M)
if count != 1:
    raise SystemExit('未在 pubspec.yaml 中找到 version 字段')
open(path, 'w', encoding='utf-8').write(updated)
print(f'✓ pubspec.yaml 已更新为 version: {ver}+{build}')
PY

# 2. 先退出正在运行的本地 macOS 应用，避免 hdiutil 打包报资源忙
pkill -f "fuck_music.app/Contents/MacOS/fuck_music" >/dev/null 2>&1 || true
sleep 1

# 3. 编译三端 Release 产物（含 macOS 自更新 ZIP + 首次安装 DMG + Android APK + iOS IPA）
bash "$ROOT_DIR/scripts/build-apps.sh" all

# 4. 计算 SHA-256 并生成 update-manifest.json
MANIFEST_PATH="$OUT_DIR/update-manifest.json"
python3 - "$OUT_DIR" "$MANIFEST_PATH" "$REPO" "$TAG" "$VERSION" "$BUILD_NUM" "$NOTES" "$FORCE_UPDATE" <<'PY'
import hashlib, json, os, sys
from datetime import datetime, timezone

out_dir, manifest_path, repo, tag, ver, build, notes, force_raw = sys.argv[1:9]

def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()

candidates = {
    'android': ('FuckMusic-Android-release.apk', 'apk'),
    'macos': ('FuckMusic-macOS-arm64.zip', 'zip'),
    'ios': ('FuckMusic-iOS-sideload.ipa', 'ipa'),
    'windows': ('FuckMusic-Windows-x64-Setup.exe', 'exe'),
}

platforms = {}
for plat, (fname, kind) in candidates.items():
    fpath = os.path.join(out_dir, fname)
    if os.path.isfile(fpath):
        platforms[plat] = {
            'fileName': fname,
            'size': os.path.getsize(fpath),
            'sha256': sha256_file(fpath),
            'kind': kind,
            'url': f'https://github.com/{repo}/releases/download/{tag}/{fname}',
        }

manifest = {
    'version': ver,
    'buildNumber': int(build),
    'tag': tag,
    'publishedAt': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
    'notes': notes,
    'force': force_raw.lower() in ('1', 'true', 'yes'),
    'platforms': platforms,
}

with open(manifest_path, 'w', encoding='utf-8') as f:
    json.dump(manifest, f, ensure_ascii=False, indent=2)
print(f'✓ 已生成校验清单: {manifest_path}')
for k, v in platforms.items():
    print(f'  - {k}: {v["fileName"]} ({v["size"]} bytes, sha256={v["sha256"][:16]}...)')
PY

# 5. 上传至 GitHub Releases（若 Tag 已存在则原地覆盖资产并更新说明）
ASSETS=()
for f in \
  "$OUT_DIR/FuckMusic-Android-release.apk" \
  "$OUT_DIR/FuckMusic-macOS-arm64.zip" \
  "$OUT_DIR/FuckMusic-macOS-arm64.dmg" \
  "$OUT_DIR/FuckMusic-iOS-sideload.ipa" \
  "$MANIFEST_PATH"; do
  if [[ -f "$f" ]]; then
    ASSETS+=("$f")
  fi
done

echo ""
echo "==> 推送产物至 GitHub Releases ($REPO @ $TAG)..."
if gh release view "$TAG" -R "$REPO" >/dev/null 2>&1; then
  gh release edit "$TAG" -R "$REPO" --title "Fuck Music $TAG" --notes "$NOTES"
  gh release upload "$TAG" -R "$REPO" --clobber "${ASSETS[@]}"
else
  gh release create "$TAG" -R "$REPO" \
    --title "Fuck Music $TAG" \
    --notes "$NOTES" \
    "${ASSETS[@]}"
fi

echo ""
echo "=========================================="
echo "✅ 发版成功！"
echo "Release 页面: https://github.com/$REPO/releases/tag/$TAG"
echo "更新检查接口: https://fuckmusic.020909.xyz/api/app/update?platform=macos&refresh=1"
echo "=========================================="
