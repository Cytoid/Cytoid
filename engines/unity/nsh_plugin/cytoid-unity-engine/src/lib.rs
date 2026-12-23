//! Cytoid's Unity host bridge as an [nshm](https://nsh.dev/docs/nshm): what
//! `App.tsx` imports from `cytoid-unity-engine` (the `UnityEngine` module),
//! speaking the `cytoid.game-core.v2` protocol of
//! `docs/host-protocol-v2.md`.
//!
//! ```text
//! src/runtime_state.rs   T3: the runtime lifecycle state machine
//! src/failure.rs         T4/T5/T6: runtime-failure synthesis and routing
//! src/mock_bridge.rs     the mock engine (desktop, simulator, no artifact)
//! src/bridge.rs          the shared bridge, listeners, waiters, backends
//! src/android.rs         Android: JNI host (UnityHostCallback / UnityAndroidHost)
//! src/ios.rs             iOS: UnityFramework loaded at run time
//! ```

#![forbid(unsafe_op_in_unsafe_fn)]

mod bridge;
mod failure;
mod mock_bridge;
mod protocol;
mod runtime_state;

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "ios")]
mod ios;

use std::time::Duration;

use nsh_core::element::Later;
use nsh_core::prelude::*;

/// The host protocol of the embedded gameplay core: the runtime's lifecycle
/// (`getEngineMode`, `queryRuntimeStatus`, `ensureRuntimeStarted`,
/// `waitForReady`, `showGameSurface`, `hideGameSurface`), `send` for
/// host → engine envelopes, `on("message")` for the engine's and
/// `clearActiveSession` for a session the host's watchdog gave up on.
#[module]
pub struct UnityEngine;

#[native_module("cytoid-unity-engine")]
fn native(registry: &mut Registry) {
    registry.module::<UnityEngine>();
}

/// A function of `UnityEngine` runs on the engine thread with the run's
/// bridge: the per-VM `Runtime` that holds the shared state.
fn runtime(sys: &System) -> std::rc::Rc<bridge::Runtime> {
    bridge::Runtime::get(sys)
}

#[module]
impl UnityEngine {
    /// `"unity"` when this build carries the Unity runtime, else `"mock"`
    /// (desktop, the iOS Simulator, a build without the artifacts).
    pub fn get_engine_mode() -> String {
        bridge::engine_mode().to_owned()
    }

    /// The v2 runtime snapshot as JSON: `{ engine, mode, state, generation,
    /// activeSessionId? , error? }`, with `state` one of `unavailable`,
    /// `starting`, `ready`, `busy`, `suspended`, `failed`.
    pub fn query_runtime_status(sys: System) -> String {
        runtime(&sys).shared.snapshot_json()
    }

    /// Starts the engine runtime (or brings a warm-resident one back).
    /// Readiness is the engine's to acknowledge: await `waitForReady`.
    pub fn ensure_runtime_started(sys: System, cx: CallCx<'_>) {
        bridge::ensure_started(&runtime(&sys), cx);
    }

    /// Resolves once the engine is ready; rejects with `runtime_not_ready`
    /// after `timeoutMs` (no timeout: waits for as long as the app runs), or
    /// with the runtime's error if it fails meanwhile.
    pub async fn wait_for_ready(sys: System, timeout_ms: Option<u32>) -> Result<(), String> {
        runtime(&sys)
            .shared
            .wait_for_ready(timeout_ms.map(|ms| Duration::from_millis(u64::from(ms))))
            .await
    }

    /// Shows the engine surface (Android: the Unity Activity; iOS: the Unity
    /// window). A promise: rejected with `unity_launch_failed` when the
    /// platform cannot.
    pub fn show_game_surface(sys: System, cx: CallCx<'_>) -> Later<()> {
        bridge::show_surface(&runtime(&sys), cx)
    }

    /// Hides the engine surface and restores the host's; the runtime stays
    /// resident (`state` becomes `suspended`).
    pub fn hide_game_surface(sys: System, cx: CallCx<'_>) {
        bridge::hide_surface(&runtime(&sys), cx);
    }

    /// The host gives up on the active session (its `health.check` watchdog
    /// timed out): the bridge forgets it, so the runtime is `ready` again
    /// instead of staying `busy` with a session that will never answer. A
    /// no-op for any other session id.
    pub fn clear_active_session(session_id: String, sys: System) {
        runtime(&sys).shared.clear_active_session(&session_id);
    }

    /// Copies a bundled asset directory into a writable local cache directory
    /// and returns its `file://` VFS root URI (with trailing slash) for
    /// `session.start.level.assets.vfsUri`.
    pub fn materialize_asset_dir(
        asset_prefix: String,
        dest_subdir: String,
    ) -> Result<String, String> {
        materialize_asset_dir_impl(&asset_prefix, &dest_subdir)
    }

    /// Sends a `cytoid.game-core.v2` envelope to the engine. Throws on an
    /// envelope that is not one (wrong schema, missing id or payload).
    pub fn send(sys: System, envelope_json: String, cx: CallCx<'_>) -> Result<(), String> {
        bridge::send(&runtime(&sys), &envelope_json, cx)
    }

    /// Listens to `event` (`"message"`): every engine → host envelope of
    /// this app run, as the JSON string it arrived as, starting with those
    /// that arrived before the first listener. Returns the function that
    /// stops listening.
    pub fn on(
        event: String,
        #[args(message)] listener: Callback<String, ()>,
        sys: System,
        cx: CallCx<'_>,
    ) -> Result<Stop, String> {
        bridge::on_message(&runtime(&sys), &event, listener, cx)
    }
}

#[cfg(target_os = "android")]
fn materialize_asset_dir_impl(asset_prefix: &str, dest_subdir: &str) -> Result<String, String> {
    crate::android::materialize_asset_dir(asset_prefix, dest_subdir)
}

#[cfg(not(target_os = "android"))]
fn materialize_asset_dir_impl(asset_prefix: &str, dest_subdir: &str) -> Result<String, String> {
    let trimmed = asset_prefix.trim_matches('/');
    if let Ok(cwd) = std::env::current_dir() {
        let dir = cwd.join("assets").join(trimmed);
        if dir.is_dir() {
            let abs = std::fs::canonicalize(&dir).unwrap_or(dir);
            let path = abs.to_string_lossy();
            let path = path.trim_end_matches('/');
            return Ok(format!("file://{path}/"));
        }
    }
    Ok(format!("file:///tmp/cytoid/{dest_subdir}/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn declarations_name_every_function_as_tsx_sees_it() {
        let mut registry = Registry::ui_set("test/cytoid-unity-engine");
        registry.module::<UnityEngine>();
        let declarations = nsh_core::element::declarations(&registry, &[]);
        for expected in [
            "export interface UnityEngineModule",
            "getEngineMode(): string;",
            "queryRuntimeStatus(): string;",
            "ensureRuntimeStarted(): void;",
            "waitForReady(timeoutMs?: number | null): Promise<void>;",
            "showGameSurface(): Promise<void>;",
            "hideGameSurface(): void;",
            "clearActiveSession(sessionId: string): void;",
            "materializeAssetDir(assetPrefix: string, destSubdir: string): string;",
            "send(envelopeJson: string): void;",
            "on(event: string, listener: (message: string) => void): () => void;",
            "export declare const UnityEngine: UnityEngineModule;",
        ] {
            assert!(
                declarations.contains(expected),
                "missing `{expected}` in:\n{declarations}"
            );
        }
    }
}
