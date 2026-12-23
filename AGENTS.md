# AGENTS.md — Cytoid Core Unity

> **IMPORTANT: Keep this file up-to-date.** When build paths, integration targets, or the ecosystem layout change, update this document. An outdated AGENTS.md is worse than none.

## Project Overview

**Cytoid** is a monorepo. The Unity gameplay core lives in `engines/unity/` and handles note rendering, audio, hit detection, scoring, and the storyboard engine. It is extracted/evolved from the legacy Unity-only client and is designed to be embedded by a **bridge host** via an engine-agnostic JSON protocol. The reference host is **NSH** (Rust nshm + TSX) at `engines/unity/nsh_plugin/`.

| Item | Value |
|------|-------|
| Unity editor | **6000.0.75f1** (`engines/unity/ProjectSettings/ProjectVersion.txt`) |
| Language | C# (core), Rust + TypeScript/TSX (NSH host bridge) |
| Remote | `origin` → `https://github.com/Cytoid/Cytoid.git` |
| Upstream reference | `upstream` → `https://github.com/Cytoid/Cytoid-private.git` (legacy production client) |
| Unity project root | `engines/unity/` |
| Host-agnostic tools | `engines/unity/tool/` (AAR / xcframework packaging, vendor install, manifests) |
| Local artifacts (gitignored) | `engines/unity/.cytoid_game_core/{artifacts,exports,build}/` |
| Reference host (NSH) | `engines/unity/nsh_plugin/` — `cytoid-unity-engine/` (Rust nshm) + `example/` (TSX app) |

### Runtime modes

`GameEmbedMode` (`engines/unity/Assets/Scripts/Host/GameEmbedMode.cs`) selects behavior at compile/runtime:

| Mode | Define / trigger | Behavior |
|------|------------------|----------|
| **Standalone debug** | Default in Editor (no `CYTOID_BRIDGE_HOST`) | Navigation + Game for in-editor Play Mode |
| **Bridge-embedded** | `CYTOID_BRIDGE_HOST` on core artifact export builds | `CoreHostBootstrap` + `session.start` → Game; results via `GameBridge` / host protocol (v2) |

### Scenes (build order)

| Scene | Path | Role |
|-------|------|------|
| Bootstrapper | `engines/unity/Assets/Scenes/Bootstrapper.unity` | Splash (distribution-specific), loads Navigation |
| Navigation | `engines/unity/Assets/Scenes/Navigation.unity` | Menus, `ScreenManager`, local DB init |
| CoreHostBootstrap | `engines/unity/Assets/Scenes/CoreHostBootstrap.unity` | Minimal Bridge-embedded runtime bootstrap; no Navigation UI |
| Game | `engines/unity/Assets/Scenes/Game.unity` | Gameplay |

Navigation scenes remain for in-editor debugging with Play Mode. **Core artifact exports** use **CoreHostBootstrap + Game** only (`CytoidCoreBuild.CoreBuildScenes`).

## Repository Structure

```
Cytoid/
├── engines/
│   └── unity/
│       ├── Assets/             # Unity scenes, scripts, plugins, shaders, resources
│       ├── Packages/           # UPM manifest (UniTask, unity-mcp, ...)
│       ├── ProjectSettings/
│       ├── tool/               # Host-agnostic build/packaging scripts (AAR, xcframework, vendor, manifests)
│       ├── nsh_plugin/         # NSH reference host: cytoid-unity-engine (Rust nshm) + example (TSX) + tool/
│       └── .cytoid_game_core/  # gitignored: artifacts/ (AAR, xcframework), exports/ (unityLibrary, UnityLibrary), build/
├── tools/                      # Monorepo-level maintainer scripts
├── docs/                       # Monorepo-level docs (host protocol v2, vendor, mock engine)
├── .github/workflows/          # GameCI core artifact export/package
└── README.md                   # Human-oriented; may lag AGENTS.md on paths
```

### Canonical payload types (host protocol)

Host-side models mirror the C# wire types:

- C#: `engines/unity/Assets/Scripts/Game/GameLaunchPayload.cs`, `GameLaunchBridge.cs`, `GameResultBridge.cs` (and its v2 wire payloads)
- Rust (nshm): `engines/unity/nsh_plugin/cytoid-unity-engine/src/protocol.rs`
- TSX (example app): `engines/unity/nsh_plugin/example/src/models/`, `src/protocol.ts`

Protocol spec: `docs/host-protocol-v2.md` (single source of truth; the deprecated v1 doc was retired with the Flutter plugin).

**JNI / native callback (Android):** Unity C# → `NativeHostMessenger` → `org.cytoid.gamecore.UnityHostCallback.onMessage` (implemented in `engines/unity/nsh_plugin/cytoid-unity-engine/android/java/org/cytoid/gamecore/`). Host → Unity goes through `UnityAndroidHost.sendToUnity(...)` → `UnitySendMessage`.

**Native send failures (Android `sendToUnity` / `returnToHostActivity`):** when the JNI call throws, the failure is NOT surfaced synchronously to the host's `send()` call. Instead the Android backend routes it through `SharedBridge::report_native_send_failure` (`engines/unity/nsh_plugin/cytoid-unity-engine/src/bridge.rs`) per the v2 § Active-Session Runtime Failure contract:

- no active session → `engine.error` envelope, `error.code = "runtime_exception"`, message sanitized to `"<ExceptionClassSimpleName>: <first message line>"` (no raw stack trace).
- active session → synthesized `session.failed` with `error.code = "runtime_unreachable"` via the T4 primitive (`src/failure.rs`). Never both — active-session failures use `session.failed` ONLY; `engine.error` is for non-session failures.

**Host-side `health.check` watchdog (NSH example):** the `PlaySession` orchestration in `engines/unity/nsh_plugin/example/src/app_state.ts` arms a self-scheduling watchdog that sends `health.check` (`src/protocol.ts` `healthCheck`) every `pollIntervalMs` (10 s). First response timeout = 30 s, subsequent = 10 s. A check is skipped when a non-terminal engine envelope arrived within the last poll interval. On response timeout, the session completes with a `runtime_unreachable` failure — the same code the native bridge uses for send-failure synthesis, distinguished by the `message` field. This fills the gap the native synthesis paths don't cover: Unity main loop frozen with the process alive (storyboard death-spiral, GC stall). The C# handler is at `engines/unity/Assets/Scripts/Host/GameBridgeRouter.cs` (`HandleHealthCheck`, returns `health.ok` with `engine` / `generation` / `state` / `activeSessionId`).

**Android Unity Activity lifecycle (warm-resident):** the exclusive Unity Activity (`me.tigerhix.cytoid.CytoidPluginActivity`) is NOT `finish()`-ed on session end. `hideGameSurface()` brings the host Activity to front via `UnityAndroidHost.returnToHostActivity` (`FLAG_ACTIVITY_REORDER_TO_FRONT | FLAG_ACTIVITY_SINGLE_TOP`) and leaves the Unity Activity warm-resident in the back stack. This keeps Unity/IL2CPP/GL state alive across the typical play loop (select level → play → result → select next), eliminating the 5–15 s cold-start tax on every session.

`UnityAndroidHost.registerLifecycle(Application)` (`engines/unity/nsh_plugin/cytoid-unity-engine/android/java/org/cytoid/gamecore/UnityAndroidHost.java`) registers `Application.ActivityLifecycleCallbacks` whose `nativeOnUnityActivity{Resumed,Paused,Destroyed}` natives drive the T3 state machine (`RuntimeStateMachine` in `src/runtime_state.rs`, reached via `SharedBridge::{on_resume,on_suspend,on_surface_destroyed}` in `src/bridge.rs`):
- `onActivityPaused` (Unity Activity) → `on_suspend()` (READY|BUSY → SUSPENDED; single-slot prior state preserved).
- `onActivityResumed` → `on_resume()` (SUSPENDED → prior state).
- `onActivityDestroyed` → `on_surface_destroyed()`: if `activeSessionId != null`, T4's `SurfaceLost` trigger fires (emits `session.failed` with `error.code = "runtime_surface_lost"`, transitions to FAILED); otherwise `reset()` returns to UNAVAILABLE (caller must `ensureRuntimeStarted()` again).

In the warm-resident policy at most one Unity Activity instance may be alive across arbitrary session cycles (`AndroidBackend::has_exclusive_activity()` in `src/android.rs`); accumulation indicates an Activity leak.

The Unity Activity source lives in the AAR and is NOT editable from this repo. Lifecycle integration is exclusively via the `Application.ActivityLifecycleCallbacks` registered by `UnityAndroidHost.registerLifecycle`.

---

## Build & Debug

Core artifacts: **Cytoid → Build Android Core Artifacts** / **Cytoid → Build iOS Core Artifacts** (`engines/unity/Assets/Scripts/Editor/CytoidCoreBuild.cs`). Storyboard vendor check: **Cytoid → Log Storyboard Effects Backend**.

Exports land under `engines/unity/.cytoid_game_core/exports/`, packaged artifacts under `engines/unity/.cytoid_game_core/artifacts/unity/{android,ios}` (both gitignored). Scripts are in `engines/unity/tool/`.

### Package identifiers

| Build | `applicationId` / bundle id |
|-------|-------------------------|
| Legacy production client | `me.tigerhix.cytoid` |
| Core library (`ProjectSettings` & `CytoidCoreBuild.BridgeHostLibraryApplicationIdentifier`) | `org.cytoid.gamecore.unity` |
| Host JNI package (`CytoidCoreBuild.BridgeHostApplicationId`) | `org.cytoid.gamecore` |
| NSH example app | `dev.cytoid.nsh.unity-engine` |

### Android core artifacts (primary)

Editor: **Cytoid → Build Android Core Artifacts** (export + package in one step).

Batchmode:

```bash
UNITY="/Applications/Unity/Hub/Editor/6000.0.75f1/Unity.app/Contents/MacOS/Unity"
PROJECT="$(pwd)/engines/unity"

"$UNITY" -batchmode \
  -projectPath "$PROJECT" \
  -executeMethod CytoidCoreBuild.ExportAndroidLibrary \
  -logFile "$PROJECT/.cytoid_game_core/build/unity-android.log"
```

Do **not** pass `-quit` (see Decision Log 2026-07). Exports to `engines/unity/.cytoid_game_core/exports/android/unityLibrary`, then runs `engines/unity/tool/build_unity_aar.sh` → `engines/unity/.cytoid_game_core/artifacts/unity/android/cytoid-unity-core.aar` (+ dependency AARs).

Re-package only (after manual export edits): `engines/unity/tool/build_unity_aar.sh`

IL2CPP ARM64 export typically takes **5–15+ minutes** on a clean machine.

### iOS core artifacts

> **iOS Simulator runs mock-only because the current Unity artifact is device-only. Real-device testing is required for Unity verification.**

- Batch or **Cytoid → Build iOS Core Artifacts**: `CytoidCoreBuild.ExportIOSLibrary` exports to `engines/unity/.cytoid_game_core/exports/ios/UnityLibrary`, then runs `engines/unity/tool/build_unity_ios_framework.sh` (requires macOS + Xcode) to write `engines/unity/.cytoid_game_core/artifacts/unity/ios/UnityFramework.framework` and `UnityFramework.xcframework`.
- CI can call `CytoidCoreBuild.ExportIOSLibraryWithoutPackaging` to export the UnityLibrary Xcode project on GameCI/Linux and package it later on macOS.
- Re-package only: `engines/unity/tool/build_unity_ios_framework.sh`
- The current Unity iOS export is device-only. Simulator builds need a simulator slice in `UnityFramework.xcframework`, or no mounted Unity artifact so the host falls back to the mock runtime.

### NSH reference host (`engines/unity/nsh_plugin/`)

```bash
cd engines/unity/nsh_plugin/example
nsh check                 # type check (mock engine; no artifacts needed)
nsh test .                # headless tests (mock engine)
nsh run                   # desktop host, mock engine

# Android device: copy + sanitize the AARs and compile the JNI host jar first
cd .. && ./tool/prepare_android_artifacts.sh   # reads engines/unity/.cytoid_game_core/artifacts/unity/android
cd example && nsh package --target android --abi arm64-v8a .

# iOS device: after building UnityFramework.framework, embed it into the packaged .app
./tool/embed_ios_unity_framework.sh <App.app> [--sign <identity>]
```

Without artifacts, the nshm uses the **mock engine** (`cytoid-unity-engine/src/mock_bridge.rs`); the host protocol still works.

Optional artifact download: `CYTOID_GAME_CORE_ARTIFACT_BASE_URL` + `engines/unity/tool/setup_unity_artifacts.sh`.

### CI

`.github/workflows/unity-core-artifacts.yml` (`name: Unity Core Artifacts`) is manual-only (`workflow_dispatch`, boolean `build_ios` input). It uses GameCI `unity-builder@v4` for the Android AAR export/package and, when `build_ios` is enabled, the iOS UnityLibrary export (Linux) + `UnityFramework.xcframework` packaging on `macos-15`. The workflow uploads GitHub Actions artifacts only; it does not create release PRs, tags, GitHub Releases, or package publications.

### Batch entry points

| Method | Purpose |
|--------|---------|
| `CytoidCoreBuild.ExportAndroidLibrary` | Export Gradle library + AAR artifacts |
| `CytoidCoreBuild.ExportIOSLibrary` | Export Xcode project + UnityFramework.xcframework (device) |
| `CytoidCoreBuild.ExportIOSLibraryWithoutPackaging` | Export iOS Xcode project only; CI packages on macOS |

---

## Conventions for Agents

### Language & style

- **English** for code, comments, commit messages, and user-visible debug strings unless a feature explicitly requires localization.
- Match existing patterns in `engines/unity/Assets/Scripts/` (UniTask, Newtonsoft JSON, namespace layout).
- **Minimize scope** — prefer focused changes; do not refactor unrelated Unity or host code.

### Licensing & assets

- Optional paid packages under **`engines/unity/Assets/Vendor/<Package>/`** (gitignored), installed via maintainer zip (`engines/unity/tool/install_vendor_from_archive.sh`). Example: `engines/unity/Assets/Vendor/StoryboardFilters/`. Open-source clones use fallbacks in `engines/unity/Assets/Shaders/Storyboard/`. See `docs/vendor.md`.
- Some other commercial plugins and art are **not** in git (see upstream `Cytoid-private`). Do not commit licensed third-party assets or secrets.
- `Builds/`, `Library/`, `engines/unity/.cytoid_game_core/`, and artifact binaries are **local-only** (gitignored).

### CytoidGameCore protocol changes

If you change envelope types or payloads:

1. Update C# (`engines/unity/Assets/Scripts/Host/`, `GameLaunchPayload`, `GameResultBridge`, …).
2. Update the Rust protocol layer (`engines/unity/nsh_plugin/cytoid-unity-engine/src/protocol.rs`) and the TSX models in `engines/unity/nsh_plugin/example/src/models/` / `src/protocol.ts`.
3. Update `docs/host-protocol-v2.md`.

### Testing on device

- Prefer **core artifact builds** and `engines/unity/nsh_plugin/example` for host ↔ Unity messaging (`session.start`, `session.result`, `engine.ready`, `health.check`).
- Android logcat: `adb logcat -s Unity ActivityManager`

### Unity MCP

`engines/unity/Packages/com.coplaydev.unity-mcp` is present for editor automation; optional for agents with Unity Editor access.

---

## Decision Log

| Date | Decision | Rationale |
|------|----------|-----------|
| 2026-05 | Unity 6 (6000.0.75f1) core fork | IL2CPP / mobile toolchain modernization |
| 2026-05 | Engine-agnostic host protocol | Flutter shell; future Godot adapter |
| 2026-05 | `cytoid_game_core` plugin + versioned AAR artifacts | Example app and CI can avoid committing `unityLibrary` trees |
| 2026-05 | Dual export targets (plugin `.cytoid_game_core/exports` vs the full-app `android/unityLibrary` embed) | Plugin packaging vs full-app Gradle embed. Superseded 2026-12 by the single host-agnostic export target. |
| 2026-05 | Tier = single `session.start` session + `tierPlay` launch/result | Host orchestrates multi-stage runs; core keeps `tierHpMods` only |
| 2026-05 | No Unity disk persistence (LiteDB removed) | Settings/records/scores live in the host; core uses in-memory `LocalPlayerSettings`, `LevelRecord`, `GameLaunchSettings` |
| 2026-05 | Lunar Console removed; `game.log` forwarding | Bridge-embedded receives Unity logs; Graphy retained for in-engine profiler overlay |
| 2026-05 | Cytoid top-level menu = core artifact builds only | Flat `Cytoid/…` items; no Core Build submenu; exports use `CoreBuildScenes` + the `CYTOID_BRIDGE_HOST` define |
| 2026-06 | Host-side `health.check` watchdog in `PlaySession` | Detects Unity main-loop freeze with process alive — the gap the native bridge synthesis paths don't cover. Reuses `runtime_unreachable`; provenance in `message`. C# handler: `GameBridgeRouter.HandleHealthCheck` |
| 2026-07 | `CytoidCoreBuild` uses `EditorApplication.update` + explicit `EditorApplication.Exit(0)`; invocation MUST NOT pass `-quit` | Unity 6 batchmode + `-quit` exits the instant executeMethod returns, so `update` callbacks never fire and any async work is silently dropped. Empirically verified: `Thread.Sleep` deadlocks (compiler shares the main thread); `EditorApplication.Step()` is a no-op inside executeMethod (doesn't pump compilation, doesn't advance wall clock); `wantsToQuit` vetoes are ignored under `-quit`. CI uses game-ci/unity-builder `manualExit: true` (added in PR game-ci/unity-builder#574 specifically for this pattern). |
| 2026-07 | Unity no longer owns community-level installation, profile persistence, first-launch state, or remote asset caching | The host supplies a complete settings snapshot plus a local VFS root for every bridge session. Unity retains only session runtime state and a minimal built-in/local loader for standalone Editor debugging. |
| 2026-12 | Experimental flat note design removed in sync with Cytoid-private#111 for the release cut | Classic note rendering is the only note path. The design toggle (`use_experimental_note_design` / `visual.useExperimentalNoteDesign`), the judgement-text toggle (`display_judgement_text` / `visual.displayJudgementText`), the restore-default-colors button, and `engines/unity/Tools/FlatParity/` are gone. The experimental note AR and animations toggles stay. The replacement skin runtime (Cytoid-private#110) is ported after it merges. |
| 2026-12 | Flutter plugin removed; NSH (Rust nshm + TSX) is the mobile host; Unity core artifacts/tools moved to host-agnostic `engines/unity/.cytoid_game_core/` and `engines/unity/tool/` | One host-agnostic artifact pipeline instead of a Flutter-bound plugin. Bridge define renamed to `CYTOID_BRIDGE_HOST`; entry points `ExportAndroidLibrary` / `ExportIOSLibrary` / `ExportIOSLibraryWithoutPackaging`; library id `org.cytoid.gamecore.unity`; CI `.github/workflows/unity-core-artifacts.yml`. |

Append new rows when architecture or default paths change.

---

## Key File Index

| Topic | Location |
|-------|----------|
| Build menu / batchmode | `engines/unity/Assets/Scripts/Editor/CytoidCoreBuild.cs` |
| CI core artifacts | `.github/workflows/unity-core-artifacts.yml` |
| Host-agnostic tools | `engines/unity/tool/build_unity_aar.sh`, `engines/unity/tool/build_unity_ios_framework.sh`, `engines/unity/tool/install_vendor_from_archive.sh`, `engines/unity/tool/setup_unity_artifacts.sh`, `engines/unity/tool/write_manifest.sh`, `engines/unity/tool/verify_agents_md_paths.sh` |
| Vendor asset install | `engines/unity/tool/install_vendor_from_archive.sh`, `docs/vendor.md` |
| Game bridge | `engines/unity/Assets/Scripts/Host/GameBridge.cs` |
| Wire envelope (C#) | `engines/unity/Assets/Scripts/Host/CytoidGameCoreEnvelope.cs` |
| Game log forwarding | `engines/unity/Assets/Scripts/Host/GameLogBridge.cs` |
| Embed mode | `engines/unity/Assets/Scripts/Host/GameEmbedMode.cs` |
| Native outbound (game → bridge) | `engines/unity/Assets/Scripts/Host/NativeBridgeMessenger.cs` |
| NSH host bridge (Rust nshm) | `engines/unity/nsh_plugin/cytoid-unity-engine/src/bridge.rs`, `engines/unity/nsh_plugin/cytoid-unity-engine/src/protocol.rs`, `engines/unity/nsh_plugin/cytoid-unity-engine/src/failure.rs`, `engines/unity/nsh_plugin/cytoid-unity-engine/src/runtime_state.rs`, `engines/unity/nsh_plugin/cytoid-unity-engine/src/android.rs`, `engines/unity/nsh_plugin/cytoid-unity-engine/src/ios.rs`, `engines/unity/nsh_plugin/cytoid-unity-engine/src/mock_bridge.rs` |
| Android JNI host (Java) | `engines/unity/nsh_plugin/cytoid-unity-engine/android/java/org/cytoid/gamecore/` |
| NSH Android artifact prep | `engines/unity/nsh_plugin/tool/prepare_android_artifacts.sh` |
| NSH iOS framework embed | `engines/unity/nsh_plugin/tool/embed_ios_unity_framework.sh` |
| NSH example app (TSX) | `engines/unity/nsh_plugin/example/App.tsx`, `engines/unity/nsh_plugin/example/src/app_state.ts`, `engines/unity/nsh_plugin/example/src/protocol.ts` |
| Mock engine | `engines/unity/nsh_plugin/cytoid-unity-engine/src/mock_bridge.rs`, `docs/mock-engine.md` |
| Protocol doc | `docs/host-protocol-v2.md` |
