#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="$ROOT_DIR/packages/app"
OUT_DIR="$ROOT_DIR/release-artifacts"
TARGET="${1:-all}" # all | macos | android | ios

mkdir -p "$OUT_DIR"

PUBSPEC_VER="$(grep -E '^version:' "$APP_DIR/pubspec.yaml" | head -n 1 | awk '{print $2}' | tr -d '\r')"
APP_VERSION="${PUBSPEC_VER%%+*}"
APP_BUILD="${PUBSPEC_VER#*+}"
if [[ "$APP_BUILD" == "$PUBSPEC_VER" || -z "$APP_BUILD" ]]; then
  APP_BUILD="1"
fi

DART_DEFINES=(
  "--dart-define=FM_APP_VERSION=$APP_VERSION"
  "--dart-define=FM_BUILD_NUMBER=$APP_BUILD"
)

echo "=========================================="
echo "Fuck Music 多端原生打包构建 ($TARGET)"
echo "应用版本: v$APP_VERSION (Build $APP_BUILD)"
echo "输出目录: $OUT_DIR"
echo "=========================================="

build_macos() {
  echo ""
  echo "==> [macOS] 编译 Release .app（免沙盒，支持应用内一键替换重启）..."
  (cd "$APP_DIR" && flutter build macos --release "${DART_DEFINES[@]}")

  local APP_BUNDLE="$APP_DIR/build/macos/Build/Products/Release/fuck_music.app"
  if [[ ! -d "$APP_BUNDLE" ]]; then
    echo "错误: 未找到 macOS 构建产物 $APP_BUNDLE" >&2
    exit 1
  fi

  local STAGE_DIR
  STAGE_DIR="$(mktemp -d /tmp/fm-dmg-stage.XXXXXX)"
  trap 'rm -rf "$STAGE_DIR"' RETURN

  cp -R "$APP_BUNDLE" "$STAGE_DIR/Fuck Music.app"

  echo "==> [macOS] 封装自更新专用 .zip（ditto 完整保留符号链接与可执行权限）..."
  local ZIP_OUT="$OUT_DIR/FuckMusic-macOS-arm64.zip"
  rm -f "$ZIP_OUT"
  ditto -c -k --sequesterRsrc --keepParent "$STAGE_DIR/Fuck Music.app" "$ZIP_OUT"
  echo "✓ macOS 自更新 ZIP 已生成: $ZIP_OUT ($(du -h "$ZIP_OUT" | awk '{print $1}'))"

  echo "==> [macOS] 制作首次安装 .dmg 镜像..."
  ln -s /Applications "$STAGE_DIR/Applications"
  local DMG_OUT="$OUT_DIR/FuckMusic-macOS-arm64.dmg"
  rm -f "$DMG_OUT"
  hdiutil create -volname "Fuck Music" \
    -srcfolder "$STAGE_DIR" \
    -ov -format UDZO \
    "$DMG_OUT" >/dev/null

  echo "✓ macOS DMG 已生成: $DMG_OUT ($(du -h "$DMG_OUT" | awk '{print $1}'))"
}

ensure_android_keystore() {
  local KEYTOOL_BIN=""
  if [[ -x "/Applications/Android Studio.app/Contents/jbr/Contents/Home/bin/keytool" ]]; then
    KEYTOOL_BIN="/Applications/Android Studio.app/Contents/jbr/Contents/Home/bin/keytool"
    export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
  elif [[ -n "${JAVA_HOME:-}" && -x "$JAVA_HOME/bin/keytool" ]]; then
    KEYTOOL_BIN="$JAVA_HOME/bin/keytool"
  else
    KEYTOOL_BIN="$(command -v keytool)"
  fi

  local KEY_PROPS="$APP_DIR/android/key.properties"
  local JKS_FILE="$APP_DIR/android/release-keystore.jks"
  if [[ ! -f "$JKS_FILE" ]]; then
    echo "==> [Android] 首次构建，生成固定本地 Release 签名密钥 (方便后续直接覆盖升级)..."
    "$KEYTOOL_BIN" -genkeypair -noprompt \
      -keystore "$JKS_FILE" \
      -storetype PKCS12 \
      -keyalg RSA -keysize 2048 -validity 10000 \
      -alias fuckmusic \
      -storepass fuckmusic2026 \
      -keypass fuckmusic2026 \
      -dname "CN=Fuck Music, OU=Studio, O=FuckMusic, L=Local, S=Local, C=CN"
  fi
  if [[ ! -f "$KEY_PROPS" ]]; then
    cat > "$KEY_PROPS" <<EOF
storePassword=fuckmusic2026
keyPassword=fuckmusic2026
keyAlias=fuckmusic
storeFile=release-keystore.jks
EOF
  fi
}

build_android() {
  ensure_android_keystore
  echo ""
  echo "==> [Android] 编译 Release 正式签名 APK..."
  (cd "$APP_DIR" && flutter build apk --release "${DART_DEFINES[@]}")

  local APK_SRC="$APP_DIR/build/app/outputs/flutter-apk/app-release.apk"
  if [[ ! -f "$APK_SRC" ]]; then
    echo "错误: 未找到 Android APK $APK_SRC" >&2
    exit 1
  fi

  local APK_OUT="$OUT_DIR/FuckMusic-Android-release.apk"
  cp "$APK_SRC" "$APK_OUT"
  echo "✓ Android APK 已生成: $APK_OUT ($(du -h "$APK_OUT" | awk '{print $1}'))"
}

build_ios_sideload() {
  echo ""
  echo "==> [iOS 侧载] 编译 Release --no-codesign..."
  (cd "$APP_DIR" && flutter build ios --release --no-codesign "${DART_DEFINES[@]}")

  local IOS_APP="$APP_DIR/build/ios/iphoneos/Runner.app"
  if [[ ! -d "$IOS_APP" ]]; then
    echo "错误: 未找到 iOS 构建产物 $IOS_APP" >&2
    exit 1
  fi

  echo "==> [iOS 侧载] 封装标准侧载 IPA (支持 TrollStore / SideStore / AltStore / 自签)..."
  local STAGE_DIR
  STAGE_DIR="$(mktemp -d /tmp/fm-ipa-stage.XXXXXX)"
  trap 'rm -rf "$STAGE_DIR"' RETURN

  mkdir -p "$STAGE_DIR/Payload"
  cp -R "$IOS_APP" "$STAGE_DIR/Payload/Runner.app"

  local IPA_OUT="$OUT_DIR/FuckMusic-iOS-sideload.ipa"
  rm -f "$IPA_OUT"
  (cd "$STAGE_DIR" && zip -qry "$IPA_OUT" Payload)

  echo "✓ iOS 侧载 IPA 已生成: $IPA_OUT ($(du -h "$IPA_OUT" | awk '{print $1}'))"
}

case "$TARGET" in
  macos) build_macos ;;
  android) build_android ;;
  ios) build_ios_sideload ;;
  all)
    build_macos
    build_android
    build_ios_sideload
    ;;
  *)
    echo "用法: bash scripts/build-apps.sh [all|macos|android|ios]" >&2
    exit 1
    ;;
esac

echo ""
echo "=========================================="
echo "构建完成，产物清单："
ls -lh "$OUT_DIR"
echo "=========================================="
