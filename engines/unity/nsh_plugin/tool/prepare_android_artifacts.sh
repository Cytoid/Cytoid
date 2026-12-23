#!/usr/bin/env bash
# Prepare the Android Unity artifacts for the cytoid-unity-engine nshm crate.
#
# Copies the Unity AARs from the host-agnostic artifact cache (engines/unity/.cytoid_game_core/) into the crate's
# android/libs, sanitizes cytoid-unity-core.aar's AndroidManifest.xml (the
# library manifest's LAUNCHER/MAIN intent filter and exported Activity must
# not reach the NSH app), and compiles the JNI host Java sources
# (UnityHostCallback + UnityAndroidHost) into cytoid-unity-callback.jar with
# Java 11 bytecode.
#
# Never writes under engines/unity/.cytoid_game_core/ (read-only source).
#
# Usage: tool/prepare_android_artifacts.sh
# Env:   CYTOID_UNITY_ANDROID_ARTIFACTS_DIR  override the source artifact dir
#        ANDROID_HOME / ANDROID_SDK_ROOT      Android SDK location (required:
#                                             its android.jar compiles the JNI host jar)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CRATE="$ROOT/cytoid-unity-engine"
LIBS="$CRATE/android/libs"
OUT="$ROOT/.cytoid_game_core/artifacts/unity/android"
SRC="${CYTOID_UNITY_ANDROID_ARTIFACTS_DIR:-$ROOT/../.cytoid_game_core/artifacts/unity/android}"

for required in cytoid-unity-core.aar CytoidPlugin.aar NativeAudio.aar; do
  if [[ ! -f "$SRC/$required" ]]; then
    echo "error: missing Unity Android artifact: $SRC/$required" >&2
    cat >&2 <<'EOF'
Produce the Unity Android artifacts first:
  - Unity Editor: Cytoid -> Build Android Core Artifacts
  - or run: engines/unity/tool/setup_unity_artifacts.sh
  - or set CYTOID_UNITY_ANDROID_ARTIFACTS_DIR to a directory containing:
      cytoid-unity-core.aar, CytoidPlugin.aar, NativeAudio.aar
EOF
    exit 1
  fi
done

# Locate the Android SDK and its highest installed platform's android.jar.
SDK=""
for candidate in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do
  if [[ -n "$candidate" && -d "$candidate/platforms" ]]; then
    SDK="$candidate"
    break
  fi
done
ANDROID_JAR=""
if [[ -n "$SDK" ]]; then
  ANDROID_JAR="$(find "$SDK/platforms" -maxdepth 2 -path '*/android-*/android.jar' -type f 2>/dev/null | sort -V | tail -n 1 || true)"
fi

# Step 1: compile the JNI host Java sources into a jar (Java 11 bytecode).
# Without android.jar the jar cannot be built, and `nsh run/package --target
# android` stops on the missing library anyway: fail here, before anything is
# copied, rather than leave a half-prepared tree behind with a warning.
mkdir -p "$LIBS"
if [[ -z "$ANDROID_JAR" ]]; then
  echo "error: no android.jar found: looked for platforms/android-*/android.jar under ANDROID_HOME, ANDROID_SDK_ROOT, ~/Library/Android/sdk and ~/Android/Sdk" >&2
  echo "hint: install an Android platform (Android Studio's SDK Manager, or sdkmanager \"platforms;android-35\") or set ANDROID_HOME; cytoid-unity-callback.jar cannot be compiled without it" >&2
  exit 1
fi
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/classes"
javac --release 11 -encoding UTF-8 \
  -classpath "$ANDROID_JAR" \
  -d "$TMP/classes" \
  "$CRATE"/android/java/org/cytoid/gamecore/*.java
rm -f "$LIBS/cytoid-unity-callback.jar"
(cd "$TMP/classes" && jar --create --file "$LIBS/cytoid-unity-callback.jar" .)
rm -rf "$TMP"
trap - EXIT
echo "compiled cytoid-unity-callback.jar (Java 11 bytecode) against $ANDROID_JAR"

# Step 2: copy the AARs and sanitize cytoid-unity-core.aar's manifest.
mkdir -p "$LIBS" "$OUT"
cp -p "$SRC/CytoidPlugin.aar" "$SRC/NativeAudio.aar" "$LIBS/"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
(cd "$TMP" && unzip -q "$SRC/cytoid-unity-core.aar")

python3 - "$TMP/AndroidManifest.xml" > "$TMP/activity.txt" <<'PY'
import sys
import xml.etree.ElementTree as ET

ANDROID = "http://schemas.android.com/apk/res/android"
TOOLS = "http://schemas.android.com/tools"
ACTIVITY = "me.tigerhix.cytoid.CytoidPluginActivity"

ET.register_namespace("android", ANDROID)
ET.register_namespace("tools", TOOLS)

path = sys.argv[1]
tree = ET.parse(path)
root = tree.getroot()

# Any tools:* merge rule would stop nsh 0.10.1's manifest merger; the Unity
# export declares none, but strip them defensively from the whole document.
for elem in root.iter():
    for key in [k for k in elem.attrib if k.startswith("{" + TOOLS + "}")]:
        del elem.attrib[key]

target = None
for activity in root.iter("activity"):
    if activity.get("{" + ANDROID + "}name") == ACTIVITY:
        target = activity
        break
if target is None:
    sys.exit("error: activity " + ACTIVITY + " not found in AndroidManifest.xml")

for child in list(target):
    if child.tag == "intent-filter":
        target.remove(child)

target.attrib.pop("{" + ANDROID + "}label", None)
for attr, value in (
    ("exported", "false"),
    ("excludeFromRecents", "true"),
    ("launchMode", "singleTop"),
    ("screenOrientation", "landscape"),
    ("taskAffinity", ""),
):
    target.set("{" + ANDROID + "}" + attr, value)

ET.indent(tree, space="    ")
tree.write(path, xml_declaration=True, encoding="utf-8")
print(ET.tostring(target, encoding="unicode").strip())
PY
SANITIZED_ACTIVITY="$(cat "$TMP/activity.txt")"

rm -f "$OUT/cytoid-unity-core.aar"
# Keep classes.jar and libs/unity-classes.jar INSIDE the AAR: nsh packs the
# embedded jars itself; extracting them into android/libs would duplicate classes.
(cd "$TMP" && zip -q -r -X "$OUT/cytoid-unity-core.aar" .)
cp -p "$OUT/cytoid-unity-core.aar" "$LIBS/cytoid-unity-core.aar"
rm -rf "$TMP"
trap - EXIT

# Step 3: verify the sanitized manifest loudly.
MANIFEST="$(unzip -p "$LIBS/cytoid-unity-core.aar" AndroidManifest.xml)"
FAILED=0
for bad in "LAUNCHER" "android.intent.action.MAIN" "<intent-filter" "tools:" "android:label"; do
  if grep -q -F -- "$bad" <<<"$MANIFEST"; then
    echo "error: sanitized cytoid-unity-core.aar manifest still contains: $bad" >&2
    FAILED=1
  fi
done
for good in \
  'android:exported="false"' \
  'android:excludeFromRecents="true"' \
  'android:launchMode="singleTop"' \
  'android:screenOrientation="landscape"' \
  'android:taskAffinity=""' \
  "me.tigerhix.cytoid.CytoidPluginActivity"; do
  if ! grep -q -F -- "$good" <<<"$MANIFEST"; then
    echo "error: sanitized cytoid-unity-core.aar manifest is missing: $good" >&2
    FAILED=1
  fi
done

for aar in CytoidPlugin.aar NativeAudio.aar; do
  other="$(unzip -p "$LIBS/$aar" AndroidManifest.xml 2>/dev/null || true)"
  if grep -q -i -E 'tools:|LAUNCHER' <<<"$other"; then
    echo "warning: $aar manifest contains tools: attributes or a LAUNCHER category (not modified)" >&2
  fi
done

echo
echo "Android libraries in $LIBS:"
ls -lh "$LIBS"
echo
echo "Android SDK used: $SDK"
echo "android.jar: $ANDROID_JAR"
echo "sanitized activity:"
echo "$SANITIZED_ACTIVITY"

if [[ "$FAILED" -ne 0 ]]; then
  exit 1
fi
