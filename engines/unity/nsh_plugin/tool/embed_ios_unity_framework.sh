#!/usr/bin/env bash
# Embed UnityFramework.framework into a packaged iOS .app bundle.
#
# nsh 0.10.1 limitation: `nsh package --target ios` does not embed dynamic
# frameworks automatically. After packaging, run this script on the packaged
# .app; it copies UnityFramework.framework into <App>.app/Frameworks/ and,
# when --sign is given, signs the framework first and then the app. Without
# the framework in <App>.app/Frameworks/, cytoid-unity-engine's iOS backend
# probe finds nothing and the app stays on the mock engine.
#
# The current Unity iOS export is device-only: UnityFramework.xcframework has
# no simulator slice, so the iOS Simulator always stays on the mock engine.
#
# Usage: embed_ios_unity_framework.sh <App.app> [--sign <identity>] [--framework <path/to/UnityFramework.framework>]
#   --sign <identity>     codesign identity; "-" means ad hoc
#   --framework <path>    source framework (default: $CYTOID_UNITY_IOS_FRAMEWORK,
#                         else ../flutter_plugin/.cytoid_game_core/artifacts/unity/ios/UnityFramework.framework)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP=""
IDENTITY=""
SRC=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --sign)
      if [[ $# -lt 2 ]]; then
        echo "error: --sign needs an identity (use \"-\" for ad hoc)" >&2
        exit 2
      fi
      IDENTITY="$2"
      shift 2
      ;;
    --framework)
      if [[ $# -lt 2 ]]; then
        echo "error: --framework needs a path" >&2
        exit 2
      fi
      SRC="$2"
      shift 2
      ;;
    -h|--help)
      sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    -*)
      echo "error: unknown option: $1" >&2
      exit 2
      ;;
    *)
      if [[ -z "$APP" ]]; then
        APP="$1"
      else
        echo "error: unexpected argument: $1" >&2
        exit 2
      fi
      shift
      ;;
  esac
done

if [[ -z "$APP" ]]; then
  echo "usage: $0 <App.app> [--sign <identity>] [--framework <path/to/UnityFramework.framework>]" >&2
  exit 2
fi

if [[ ! -d "$APP" || "$APP" != *.app ]]; then
  echo "error: $APP is not an existing directory ending in .app" >&2
  exit 1
fi

if [[ -z "$SRC" ]]; then
  if [[ -n "${CYTOID_UNITY_IOS_FRAMEWORK:-}" ]]; then
    SRC="$CYTOID_UNITY_IOS_FRAMEWORK"
  else
    SRC="$ROOT/../flutter_plugin/.cytoid_game_core/artifacts/unity/ios/UnityFramework.framework"
  fi
fi

if [[ ! -d "$SRC" || "$SRC" != *.framework ]]; then
  echo "error: $SRC is not an existing directory ending in .framework" >&2
  echo "hint: pass --framework <path/to/UnityFramework.framework> or set CYTOID_UNITY_IOS_FRAMEWORK" >&2
  exit 1
fi

DEST="$APP/Frameworks/UnityFramework.framework"
mkdir -p "$APP/Frameworks"
rm -rf "$DEST"
cp -R "$SRC" "$APP/Frameworks/"
echo "Embedded $SRC -> $DEST"
if [[ ! -f "$DEST/UnityFramework" ]]; then
  echo "warning: $DEST/UnityFramework binary not found" >&2
fi

if [[ -n "$IDENTITY" ]]; then
  if command -v codesign >/dev/null 2>&1; then
    # Re-signing the app must not drop its entitlements (app groups, keychain
    # access, the Unity export's...): read the ones it was signed with and pass
    # them along. An unsigned or ad hoc app has none.
    ENTITLEMENTS="$(mktemp)"
    if codesign -d --entitlements - --xml "$APP" >"$ENTITLEMENTS" 2>/dev/null &&
      grep -q "<key>" "$ENTITLEMENTS"; then
      ENTITLEMENT_ARGS=(--entitlements "$ENTITLEMENTS")
      echo "Preserving the app's existing entitlements ($(grep -o "<key>" "$ENTITLEMENTS" | wc -l | tr -d ' ') keys)"
    else
      ENTITLEMENT_ARGS=()
    fi
    codesign --force --sign "$IDENTITY" --timestamp=none "$DEST"
    codesign --force --sign "$IDENTITY" --timestamp=none "${ENTITLEMENT_ARGS[@]}" "$APP"
    rm -f "$ENTITLEMENTS"
    codesign --verify --deep --strict "$APP"
    echo "Signed $DEST and $APP with identity '$IDENTITY'; codesign --verify --deep --strict passed"
  else
    echo "warning: codesign not found; skipping signing" >&2
  fi
else
  echo "No --sign given; skipped codesigning."
fi
