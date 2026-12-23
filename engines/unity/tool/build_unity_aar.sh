#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXPORT_ROOT="$ROOT_DIR/.cytoid_game_core/exports/android/unityLibrary"
ARTIFACT_DIR="$ROOT_DIR/.cytoid_game_core/artifacts/unity/android"
AAR_OUT="$EXPORT_ROOT/unityLibrary/build/outputs/aar/unityLibrary-release.aar"
GRADLE_VERSION="${CYTOID_GRADLE_VERSION:-8.13}"

configure_java_home() {
  local android_player_dir candidate java_home local_properties sdk_dir

  if [[ -n "${JAVA_HOME:-}" && -x "$JAVA_HOME/bin/java" ]]; then
    return 0
  fi

  for local_properties in "$EXPORT_ROOT/local.properties"; do
    if [[ -f "$local_properties" ]]; then
      sdk_dir="$(sed -n 's/^sdk\.dir=//p' "$local_properties" | tail -n 1)"
      if [[ -n "$sdk_dir" ]]; then
        android_player_dir="${sdk_dir%/SDK}"
        java_home="$android_player_dir/OpenJDK"
        if [[ -x "$java_home/bin/java" ]]; then
          export JAVA_HOME="$java_home"
          export PATH="$JAVA_HOME/bin:${PATH:-}"
          return 0
        fi
      fi
    fi
  done

  for candidate in /Applications/Unity/Hub/Editor/*/PlaybackEngines/AndroidPlayer/OpenJDK; do
    if [[ -x "$candidate/bin/java" ]]; then
      export JAVA_HOME="$candidate"
      export PATH="$JAVA_HOME/bin:${PATH:-}"
      return 0
    fi
  done

  return 0
}

download_gradle_distribution() {
  local gradle_root gradle_zip gradle_cmd

  gradle_root="$ROOT_DIR/.cytoid_game_core/build/gradle-bin"
  gradle_zip="$ROOT_DIR/.cytoid_game_core/build/gradle-${GRADLE_VERSION}-bin.zip"
  gradle_cmd="$gradle_root/gradle-${GRADLE_VERSION}/bin/gradle"

  if [[ ! -x "$gradle_cmd" ]]; then
    mkdir -p "$gradle_root" "$(dirname "$gradle_zip")"
    curl -fL "https://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip" -o "$gradle_zip"
    unzip -q "$gradle_zip" -d "$gradle_root"
  fi

  echo "$gradle_cmd"
}

if [[ ! -d "$EXPORT_ROOT/unityLibrary" ]]; then
  echo "Unity export missing at $EXPORT_ROOT" >&2
  echo "Run: Unity -batchmode -projectPath engines/unity -executeMethod CytoidCoreBuild.ExportAndroidLibrary (no -quit; the buildMethod calls EditorApplication.Exit(0) explicitly)" >&2
  exit 1
fi

STRINGS_XML="$EXPORT_ROOT/unityLibrary/src/main/res/values/strings.xml"
if [[ -f "$STRINGS_XML" ]] && ! grep -q 'name="app_name"' "$STRINGS_XML"; then
  echo "Injecting missing app_name into $STRINGS_XML"
  python3 - "$STRINGS_XML" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
if 'name="app_name"' in text:
    raise SystemExit(0)
insert = '  <string name="app_name">Cytoid</string>\n'
if "<resources>" in text:
    text = text.replace("<resources>\n", "<resources>\n" + insert, 1)
else:
    text = '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n' + insert + '</resources>\n'
path.write_text(text, encoding="utf-8")
PY
fi

GRADLE_CMD=()

# Unity's exported Gradle project ships its own wrapper; fall back to a Gradle on
# PATH, then to a downloaded distribution.
if [[ -x "$EXPORT_ROOT/gradlew" ]]; then
  GRADLE_CMD=("./gradlew")
elif command -v gradle >/dev/null 2>&1; then
  GRADLE_CMD=("gradle")
else
  GRADLE_CMD=("$(download_gradle_distribution)")
fi

configure_java_home

export GRADLE_USER_HOME="${GRADLE_USER_HOME:-$ROOT_DIR/.cytoid_game_core/build/gradle}"
mkdir -p "$GRADLE_USER_HOME"

(cd "$EXPORT_ROOT" && "${GRADLE_CMD[@]}" :unityLibrary:assembleRelease --no-daemon)

mkdir -p "$ARTIFACT_DIR"
cp "$AAR_OUT" "$ARTIFACT_DIR/cytoid-unity-core.aar"
cp "$EXPORT_ROOT/unityLibrary/libs/"*.aar "$ARTIFACT_DIR/"
echo "Installed cytoid-unity-core.aar to $ARTIFACT_DIR"
