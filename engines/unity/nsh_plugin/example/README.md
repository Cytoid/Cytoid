# Cytoid Unity Engine playground

A TSX app exercising `cytoid-unity-engine`, the nshm wrapping Cytoid's
Unity gameplay core host bridge (`cytoid.game-core.v2` protocol,
`docs/host-protocol-v2.md`). It replicates the Flutter playground
(`../../flutter_plugin/example/`) on nsh with [nsh-material](https://github.com/Teages/nsh-material):
dark Material 3 from Cytoid's `#00a8a8` seed, a responsive navigation suite
(bottom bar on compact windows, rail on medium/expanded), and a snackbar host.

## Destinations

| Destination | Screen | What it does |
|-------------|--------|--------------|
| **Play** | `LevelSelectScreen` | The bundled song list (`8bit Adventurer`: Easy 4, Hard 8, Extreme 14) as cover cards; a card plays its first difficulty, each button its chart, with the Mods screen's mode/mods. |
| **Tier** | `TierStageDebugScreen` | Level + difficulty, `tierId` / `stageIndex` / `stageCount` / `maxHealth` / `initialHealth` / `initialCombo` / `introLabel` fields (validated), the tier mod chips, and **Start Tier session**. A `tierRetry` outcome shows "User want to retry the tier.". |
| **Mods** | `ModsSelectionScreen` | Mode chips (Standard → `ranked`, Practice, Calibration) and the 15 mod chips with their mutual exclusions (`Fast`↔`Slow`, `FlipAll`↔`FlipX`/`FlipY`, `Hard`↔`ExHard`, Auto family↔`AP`/`FC`). |
| **Settings** | `SettingsScreen` | General / Gameplay / Visual / Advanced tabs: every setting of the Flutter playground with the same defaults, ranges, options and v2 wire mapping (`toV2SettingsPayload`). **Global calibration** launches the hidden `offset_guide` level in `globalCalibration` mode and writes the returned offset into the settings. |
| **Logs** | `UnityLogsScreen` | The `logs.batch` entries (`UnityLogStore`: de-duplicated, chronological, 500 cap, newest first, Clear) and an **Engine Runtime** strip (`engine`, `state`, `generation`, `session`) with **Start Runtime** / **Health Check**. |

A play goes through the game route (`GameSessionScreen`: the handoff phase,
a progress ring, **Cancel** → `session.cancel` `userBack`, and the amber
`MOCK ENGINE` badge while the mock runtime answers) to the result route
(`ResultScreen`: hero, outcome, error, calibration offsets, tier block, score,
telemetry). The app state lives in `src/app_state.ts`; the models in
`src/models/`.

## Run

```sh
nsh run          # desktop host, mock engine (no Unity artifact needed)
nsh check        # type check against the generated declarations
nsh test         # App.test.tsx + src/**/*.test.ts on the headless phone-sized host (mock engine)
```

On a device, prepare the Unity artifacts first and pick the target:

```sh
../tool/prepare_android_artifacts.sh
nsh run --target android

../tool/embed_ios_unity_framework.sh   # after building the iOS Unity framework
nsh run --target ios
```

Package the Android APK (arm64-v8a only; the prebuilt AAR has no other ABI):

```sh
nsh package --target android --abi arm64-v8a .
```

## Engine modes

- **mock** — desktop, the iOS Simulator, or a build without the Unity
  artifacts. Implements the same v2 protocol semantics without scoring, a VFS
  or rendering: `engine.ready` after 150 ms, `session.started` immediately,
  `logs.batch` after 600 ms, `session.result completed` (score 950000) after
  900 ms, `session.result cancelled` on cancel, a `calibration` outcome with
  zero offsets for calibration modes, a `tier` block for tier sessions, and
  structured rejections for invalid `session.start` payloads.
- **unity** — a build carrying the Android/iOS Unity backend. `getEngineMode()`
  reports `"unity"`; the bridge talks to the Unity Activity (Android) or
  `UnityFramework` (iOS) and forwards the same v2 envelopes.

## Levels

- `8bit Adventurer` (`io.cytoid.8bit_adventurer`) is not committed. On Android
  `UnityEngine.materializeAssetDir("Levels/io.cytoid.8bit_adventurer.cytoidlevel",
  "levels/io.cytoid.8bit_adventurer")` unzips it from `cytoid-unity-core.aar`;
  on desktop it is read from `assets/levels/io.cytoid.8bit_adventurer/` when
  present. The cover art falls back to a tonal surface when the file is missing.
- `offset_guide` (`teages.offset_guide`, hidden from the song list) is
  committed under `assets/levels/offset_guide/` and used by **Global
  calibration**. It is not in the AAR: on Android it only resolves when the
  host bundles `assets/` into the APK, otherwise the handoff fails into the
  result screen with `example_session_error` ("Asset not found …").

The app registers `engine.on("message", …)` before mount so envelopes emitted
before the listener existed are replayed into the log store and the status.
`PlaySession` in `src/protocol.ts` mirrors the Dart reference (`play_session.dart`
plus the `health.check` watchdog defaults: 10 s poll, 30 s first response
timeout, 10 s steady timeout).
