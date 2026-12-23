# CytoidGameCore Mock Engine

Status: **behavior contract / design note**.

This document defines what the mock engine is expected to do, where the current
implementation differs, and how it should evolve alongside
`docs/host-protocol-v2.md`.

## Purpose

The mock engine exists for two different use cases:

1. **Automated tests**
   - Simulate Unity responses deterministically.
   - Exercise host session orchestration, routing, settings application,
     error handling, result handling, and log handling without starting Unity.
   - Produce predictable outcomes that can be asserted in unit, widget, and
     integration tests.
2. **Non-Unity UI development**
   - Act as a placeholder runtime while developing host UI in environments
     where Unity is unavailable or undesirable, such as desktop or Simulator UI
     work.
   - Reduce simulator/device pressure during ordinary UI development.
   - Let result screens, loading screens, tier flows, settings screens, and
     error states be developed without Unity artifacts.

The mock engine is **not** a gameplay simulator. It should not try to reproduce
Unity rendering, audio timing, chart parsing, hit detection, scoring, or
anti-cheat behavior.

## Current Implementation

The mock engine is a single pure-Rust implementation:
`engines/unity/nsh_plugin/cytoid-unity-engine/src/mock_bridge.rs`.

Current activation:

The nshm selects the mock when no Unity backend is available: desktop
`nsh check` / `nsh test`, and the iOS Simulator (the current Unity iOS artifact
is device-only). Android/iOS device builds use the Unity backend when the core
artifacts are present (Android via
`engines/unity/nsh_plugin/tool/prepare_android_artifacts.sh`, iOS via
`engines/unity/nsh_plugin/tool/embed_ios_unity_framework.sh`).

Current behavior:

- Emits `engine.ready` after 150 ms.
- Emits `session.started` immediately for a valid `session.start`.
- Emits `logs.batch` after 600 ms.
- Returns a `session.result` with `outcome.kind = "completed"` and score 950000
  after 900 ms.
- Returns a `session.result` with `outcome.kind = "cancelled"` on cancel.
- Returns a `calibration` outcome with zero offsets for calibration modes.
- Returns a `tier` block for tier sessions.
- Returns structured rejections for invalid `session.start` payloads.
- Responds to `health.check` with `health.ok`.
- Responds to `settings.apply` with `settings.applied`.

The mock is still fixed-behavior rather than scenario-driven, so the scenario
model below remains the target.

## Desired Architecture

The mock should be a first-class runtime implementation behind the same
host-facing `UnityEngine` module interface as the Unity backends.

Recommended layers:

```text
Host app / tests (nsh, TSX)
  -> cytoid-unity-engine nshm (`UnityEngine` module)
     -> Android / iOS Unity backends
     -> MockGameCoreBridge (pure Rust; scenario-driven target)
```

The important distinction is that the mock should not depend on Android or iOS
native code. It is available as a pure Rust implementation (`mock_bridge.rs`)
so desktop `nsh check` / `nsh test` and UI previews can use it.

Platform backends should share scenarios and fixtures with the pure Rust mock
so behavior does not drift.

## Runtime Profiles

The mock should support at least two profiles.

### Automation Profile

For tests.

Expected behavior:

- deterministic by default
- no artificial delay unless configured
- stable timestamps when configured
- stable session ids when injected by tests
- scenario outcomes selected explicitly
- no random score generation unless seeded
- throws or returns structured errors for invalid calls

Example use cases:

- `startPlay()` returns completed result.
- `startPlay()` returns failed result.
- `startPlay()` returns rejected result for invalid launch payload.
- `session.cancel()` returns cancelled result.
- health check fails after N checks to test lost-engine handling.
- settings update returns partial rejection.

### Placeholder Profile

For UI development.

Expected behavior:

- safe to use in desktop or Simulator development.
- can add small realistic delays for loading/result transitions.
- can produce plausible but clearly synthetic results.
- can cycle through configured scenarios from a debug menu.
- always exposes engine mode as `mock`.
- must never pretend to validate real chart, VFS, audio, storyboard, or Unity
  lifecycle behavior.

Example use cases:

- develop result screen layout.
- develop tier stage UI.
- develop loading and handoff UI.
- develop calibration result UI.
- develop settings screens and error states.

## Scenario Model

Mock behavior should be scenario-driven instead of hard-coded in platform files.

Suggested scenario shape:

```json
{
  "name": "ranked-completed",
  "engineReadyDelayMs": 0,
  "sessionResultDelayMs": 0,
  "health": {
    "failAfterChecks": null
  },
  "settings": {
    "rejectFields": []
  },
  "result": {
    "mode": "ranked",
    "mods": [],
    "outcome": {
      "kind": "completed"
    },
    "score": {
      "score": 950000,
      "accuracy": 0.97,
      "maxCombo": 500,
      "gradeCounts": {
        "perfect": 480,
        "great": 18,
        "good": 2,
        "bad": 0,
        "miss": 0
      },
      "early": 12,
      "late": 8
    },
    "flags": {
      "usedAutoMod": false
    },
    "telemetry": {
      "available": false,
      "eventsRecorded": 0,
      "bytes": 0
    }
  },
  "logs": []
}
```

Scenarios should be serializable fixtures so host tests, nshm tests, and
manual debug tools can use the same inputs.

## Required Scenarios

The mock should ship with a small set of canonical scenarios.

### `rankedCompleted`

Purpose:

- result screen development
- normal routing tests

Expected outcome:

- `mode = "ranked"`
- `outcome.kind = "completed"`
- level summary present
- score present
- no error
- `flags.usedAutoMod = false`
- `telemetry.available` reflects `options.recordPlayEvents`

### `rankedFailed`

Purpose:

- failed result UI
- retry flow tests

Expected outcome:

- `mode = "ranked"`
- `outcome.kind = "failed"`
- score may be present if the real engine supports failed score data
- no runtime error

### `practiceCompleted`

Purpose:

- practice mode result UI (lenient judgment)
- non-leaderboard upload path tests

Expected outcome:

- `mode = "practice"`
- `outcome.kind = "completed"`
- score present

### `cancelled`

Purpose:

- back navigation tests
- route cleanup tests

Expected outcome:

- `cancelled`
- cancellation reason present
- no exception-as-control-flow

### `rejectedInvalidPayload`

Purpose:

- validation UI
- launch failure handling

Expected outcome:

- `rejected`
- structured `invalid_payload` error

### `tierCompleted`

Purpose:

- tier stage result UI
- multi-stage host orchestration tests

Expected outcome:

- `completed`
- tier result present
- health/combo fields present

### `tierRetry`

Purpose:

- retry orchestration tests

Expected outcome:

- `outcome.kind = "tierRetry"` with `tierId` and `stageIndex`
- `tier` result payload present with the partial-stage ending values (health, combo, stageCount), matching the primary spec's rule that `tier` is required for all `mode = "tier"` results regardless of outcome kind

### `calibrationCompleted`

Purpose:

- offset settings UI
- calibration result handling

Expected outcome:

- `calibration`
- calibrated offset fields present

### `engineLost`

Purpose:

- liveness and recovery tests

Expected behavior:

- health checks stop responding or return `failed` after a configured point.
- if a session was active at the failure point, the mock MUST synthesize
  `session.failed` with `error.code` from the `runtime_*` family (typically
  `runtime_unreachable`), matching the primary spec's [Active-Session Runtime Failure](host-protocol-v2.md#active-session-runtime-failure)
  contract.

### `autoModSuppressesRecording`

Purpose:

- anti-cheat path tests
- auto-class mod result handling

Expected outcome:

- `mode = "ranked"` (or any mode) with `mods` containing an auto-class mod
- `outcome.kind = "completed"`
- no `session.telemetry` messages emitted
- `result.telemetry.available = false`
- `result.telemetry.eventsRecorded = 0`
- `result.flags.usedAutoMod = true`

### `settingsPartiallyRejected`

Purpose:

- settings form validation tests

Expected behavior:

- settings acknowledgement includes applied and rejected fields.

## Protocol Behavior

The mock must follow the same protocol as Unity. As of protocol v2, v1 is no
longer supported; mocks must implement v2 semantics only.

Required v2 behavior:

- `engine.ready`
- `health.check` / `health.ok`
- `settings.apply` / `settings.applied`
- `session.start` → `session.started` (accept ack) or `session.result` (reject with `outcome.kind = "rejected"`)
- `session.cancel` → `session.result` with `outcome.kind = "cancelled"`
- active-session runtime failure → `session.failed` (see `engineLost` scenario)
- optional `session.telemetry` (suppressed when auto-class mod is active)
- `logs.batch`

Cancellation must produce `session.result` with `outcome.kind = "cancelled"`
rather than a separate route-ended message. Mode and mods must be echoed in the
result. Auto-class mods must trigger the same recording suppression rule as
Unity (see `docs/host-protocol-v2.md` § Auto-class Recording Rule).

## Determinism Requirements

Automation tests must be able to control:

- ready delay
- result delay
- health-check behavior
- current time or timestamp provider
- score/result payload
- telemetry payload
- settings acknowledgement
- log batches
- error payloads

Default automation behavior should avoid timers where possible. Placeholder UI
behavior may use timers to make loading states visible.

## Visibility Requirements

Any development UI using the mock must make the runtime mode visible.

Recommended debug indicators:

- `Engine: mock`
- active scenario name
- protocol version
- whether the result is synthetic
- whether Unity artifacts are mounted but not used

This prevents developers from interpreting a mock green path as proof that Unity
startup, VFS, scene loading, or native lifecycle is correct.

## Non-Goals

The mock engine should not:

- parse charts
- play audio
- render notes
- simulate input timing
- validate storyboard behavior
- reproduce Unity memory/lifecycle behavior
- generate anti-cheat evidence
- replace real device smoke tests

## Implementation Plan

1. Keep the mock behind the same host-facing `UnityEngine` module interface as
   the Unity backends (`bridge.rs` backend trait).
2. Make `mock_bridge.rs` scenario-driven instead of fixed-behavior.
3. Define reusable scenario fixtures.
4. Mirror the canonical outcomes in the example app's tests.
5. Add tests asserting mock and Unity paths produce the same result shapes
   (`protocol.rs` envelopes).
6. Keep a debug UI indicator for engine mode and scenario name (the example
   shows a `MOCK ENGINE` badge).
7. Protocol v2 is current — update the mock alongside Unity.

## Risks If Not Fixed

- Developers may build UI against the current fixed-behavior mock and discover
  missing result states late.
- Desktop UI development would have no mock if it were native-only; the
  pure-Rust mock avoids this, but only as long as it stays in lockstep with
  Unity.
- iOS Simulator success can be mistaken for Unity success.
- Android/iOS mock behavior may drift and produce platform-specific test
  assumptions.
- Mock-only CI can pass while Unity integration is broken.
