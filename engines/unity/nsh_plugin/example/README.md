# Cytoid Unity Engine playground

A small TSX app exercising `cytoid-unity-engine`, the nshm wrapping Cytoid's
Unity gameplay core host bridge (`cytoid.game-core.v2` protocol,
`docs/host-protocol-v2.md`).

It shows the engine runtime status, buttons for the lifecycle (`Start Runtime`,
`Health Check`, `Start Session`, `Start Bad Session`, `Cancel Session`,
`Show Surface`, `Hide Surface`, `Clear Log`) and a live wire log (newest first).

## Run

```sh
nsh run          # desktop host, mock engine (no Unity artifact needed)
nsh check        # type check App.tsx against the generated declarations
nsh test         # App.test.tsx on the headless phone-sized host (mock engine)
```

On a device, prepare the Unity artifacts first and pick the target:

```sh
../tool/prepare_android_artifacts.sh
nsh run --target android

../tool/embed_ios_unity_framework.sh   # after building the iOS Unity framework
nsh run --target ios
```

## Engine modes

- **mock** — desktop, the iOS Simulator, or a build without the Unity
  artifacts. Implements the same v2 protocol semantics without scoring, a VFS
  or rendering: `engine.ready` after 150 ms, `session.started` immediately,
  `logs.batch` after 600 ms, `session.result completed` (score 950000) after
  900 ms, `session.result cancelled` on cancel, and structured rejections for
  invalid `session.start` payloads.
- **unity** — a build carrying the Android/iOS Unity backend. `getEngineMode()`
  reports `"unity"`; the bridge talks to the Unity Activity (Android) or
  `UnityFramework` (iOS) and forwards the same v2 envelopes.

The app registers `engine.on("message", …)` before mount so envelopes emitted
before the listener existed are replayed into the log. `PlaySession` in
`src/protocol.ts` mirrors the Dart reference (`play_session.dart` plus the
`health.check` watchdog defaults: 10 s poll, 30 s first response timeout, 10 s
steady timeout).
