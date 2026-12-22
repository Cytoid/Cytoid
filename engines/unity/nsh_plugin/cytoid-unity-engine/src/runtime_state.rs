//! The native runtime lifecycle (T3, v2 § Native Runtime Contract): the
//! states, the snapshot the host queries, and the state machine that owns
//! the lifecycle bookkeeping. Pure and `Send`: the bridge keeps it behind a
//! lock and drives it from the engine thread, JNI threads and the mock
//! engine alike.
//!
//! ```text
//! UNAVAILABLE → STARTING        (host requested startup)
//! STARTING    → READY           (engine.ready; generation += 1)
//! READY       → BUSY            (session.started; sets activeSessionId)
//! BUSY        → READY           (session.result; clears activeSessionId)
//! READY|BUSY  → SUSPENDED       (surface hidden / app backgrounded; saves the prior state)
//! SUSPENDED   → prior state     (resumed; single-slot memory, no stack)
//! any         → FAILED          (unrecoverable; sets lastError)
//! ```
//!
//! Pause during STARTING stays STARTING. The machine owns only the
//! bookkeeping: synthesizing a `session.failed` when a failure fires with an
//! active session is the bridge's job (`crate::failure`).

use crate::failure::GameCoreError;
use serde::{Deserialize, Serialize};

/// The runtime states, in the order the wire and the tests spell them.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuntimeState {
    /// No usable engine artifact or runtime.
    #[default]
    Unavailable,
    /// Startup was requested and is in progress.
    Starting,
    /// The engine acknowledged initialization and accepts `session.start`.
    Ready,
    /// The engine is running a session.
    Busy,
    /// Paused or hidden, resumable.
    Suspended,
    /// Startup, presentation or initialization failed.
    Failed,
}

impl RuntimeState {
    /// The wire form, e.g. `Ready` → `"ready"`.
    pub fn wire_name(self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::Starting => "starting",
            Self::Ready => "ready",
            Self::Busy => "busy",
            Self::Suspended => "suspended",
            Self::Failed => "failed",
        }
    }

    /// Parses the wire form; `None` for an unknown value.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn from_wire_name(value: &str) -> Option<Self> {
        [
            Self::Unavailable,
            Self::Starting,
            Self::Ready,
            Self::Busy,
            Self::Suspended,
            Self::Failed,
        ]
        .into_iter()
        .find(|state| state.wire_name() == value)
    }
}

/// The v2 runtime snapshot with the spec's conditional optionality:
/// `engine`, `mode`, `state` and `generation` always; `activeSessionId` only
/// when `state = "busy"`; `error` only when `state = "failed"`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSnapshot {
    /// The engine adapter id (`unity` or `mock`).
    pub engine: String,
    /// The runtime mode (`unity`, `mock` or `unavailable`).
    pub mode: String,
    /// The state.
    pub state: RuntimeState,
    /// Incremented whenever the engine runtime is recreated.
    pub generation: u32,
    /// The active session; present only when `state = "busy"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_session_id: Option<String>,
    /// The last error; present only when `state = "failed"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<GameCoreError>,
}

impl RuntimeSnapshot {
    /// The snapshot as the JSON string `query_runtime_status` returns.
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("a snapshot serializes")
    }
}

/// The lifecycle state machine shared by the real and the mock runtime.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct RuntimeStateMachine {
    state: RuntimeState,
    generation: u32,
    active_session_id: Option<String>,
    last_error: Option<GameCoreError>,
    /// Single-slot resume memory. Not a stack. Cleared on resume or failure.
    prior_state_for_resume: Option<RuntimeState>,
}

impl RuntimeStateMachine {
    /// A machine in `unavailable`, generation 0.
    pub fn new() -> Self {
        Self::default()
    }

    /// The state.
    pub fn state(&self) -> RuntimeState {
        self.state
    }

    /// The generation: bumped on every transition into `ready`.
    pub fn generation(&self) -> u32 {
        self.generation
    }

    /// The active session id, set exactly while a session is active.
    pub fn active_session_id(&self) -> Option<&str> {
        self.active_session_id.as_deref()
    }

    /// The error that failed the runtime, in `failed`.
    pub fn last_error(&self) -> Option<&GameCoreError> {
        self.last_error.as_ref()
    }

    /// Whether a session is active (the machine is `busy` with an id).
    pub fn is_busy(&self) -> bool {
        self.state == RuntimeState::Busy && self.active_session_id.is_some()
    }

    /// The v2 snapshot for `engine` / `mode`.
    pub fn snapshot(&self, engine: &str, mode: &str) -> RuntimeSnapshot {
        RuntimeSnapshot {
            engine: engine.to_owned(),
            mode: mode.to_owned(),
            state: self.state,
            generation: self.generation,
            // BUSY implies an active session by construction: the only path
            // into BUSY is on_session_started, which sets both.
            active_session_id: (self.state == RuntimeState::Busy)
                .then(|| self.active_session_id.clone())
                .flatten(),
            error: (self.state == RuntimeState::Failed)
                .then(|| self.last_error.clone())
                .flatten(),
        }
    }

    /// `unavailable → starting`. Idempotent once past `unavailable`.
    pub fn on_request_start(&mut self) {
        if self.state == RuntimeState::Unavailable {
            self.state = RuntimeState::Starting;
        }
    }

    /// `starting → ready`, or `failed → ready` on recovery. Bumps the
    /// generation on entering `ready`: the next `engine.ready` after a
    /// recreation carries an incremented generation. A no-op from any other
    /// state: a duplicate ready arriving while `busy` or `suspended` must
    /// not corrupt the active session or the suspend invariant. A
    /// recreating engine is [`Self::on_engine_recreated_ready`], once the
    /// bridge failed the active session. Does not touch `active_session_id`.
    pub fn on_engine_ready(&mut self) {
        if !matches!(self.state, RuntimeState::Starting | RuntimeState::Failed) {
            return;
        }
        self.generation = self.generation.saturating_add(1);
        self.state = RuntimeState::Ready;
        self.last_error = None;
    }

    /// The engine reported a ready of a new generation. From `starting` or
    /// `failed` (after the bridge failed the active session) this is
    /// [`Self::on_engine_ready`]; from `ready` or `suspended` with no
    /// session — recreated between sessions, or while hidden — the runtime
    /// is a new one too, and its ready carries an incremented generation.
    pub fn on_engine_recreated_ready(&mut self) {
        match self.state {
            RuntimeState::Ready | RuntimeState::Suspended => {
                self.reset();
                self.on_request_start();
                self.on_engine_ready();
            }
            _ => self.on_engine_ready(),
        }
    }

    /// `ready → busy`, setting the active session. A no-op outside `ready`.
    pub fn on_session_started(&mut self, session_id: impl Into<String>) {
        if self.state == RuntimeState::Ready {
            self.active_session_id = Some(session_id.into());
            self.state = RuntimeState::Busy;
        }
    }

    /// `busy → ready`, clearing the active session. From `suspended`, the
    /// session ended while suspended (a cancel or result that arrived during
    /// backgrounding): the session is cleared and the resume target becomes
    /// `ready`, so resuming does not land in a stale `busy` with a dead id.
    pub fn on_session_ended(&mut self) {
        match self.state {
            RuntimeState::Busy => {
                self.active_session_id = None;
                self.state = RuntimeState::Ready;
            }
            RuntimeState::Suspended => {
                self.active_session_id = None;
                self.prior_state_for_resume = Some(RuntimeState::Ready);
            }
            _ => {}
        }
    }

    /// `ready|busy → suspended`, saving the prior state for resume. Pause
    /// during `starting` stays `starting`: no transition, no resume slot.
    pub fn on_suspend(&mut self) {
        if matches!(self.state, RuntimeState::Ready | RuntimeState::Busy) {
            self.prior_state_for_resume = Some(self.state);
            self.state = RuntimeState::Suspended;
        }
    }

    /// `suspended → prior state`. A no-op outside `suspended`.
    pub fn on_resume(&mut self) {
        if self.state == RuntimeState::Suspended
            && let Some(prior) = self.prior_state_for_resume.take()
        {
            self.state = prior;
        }
    }

    /// Any → `failed`: sets the error, clears the active session and the
    /// resume slot. Whether the failure reaches the host as `session.failed`
    /// or `engine.error` is decided by the bridge from the active session id
    /// before this call.
    pub fn on_failure(&mut self, error: GameCoreError) {
        self.last_error = Some(error);
        self.active_session_id = None;
        self.prior_state_for_resume = None;
        self.state = RuntimeState::Failed;
    }

    /// Clears the active session without changing state: a session cancelled
    /// by backgrounding while suspended (T3 lifecycle rule).
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn clear_active_session_for_cancellation(&mut self) {
        self.active_session_id = None;
    }

    /// Back to `unavailable`: the surface was destroyed with no session
    /// active, and the host must request startup again. The generation is
    /// not reset — the next `engine.ready` bumps it from where it was — and
    /// `active_session_id` is already `None` by contract.
    pub fn reset(&mut self) {
        self.state = RuntimeState::Unavailable;
        self.last_error = None;
        self.prior_state_for_resume = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn machine() -> RuntimeStateMachine {
        RuntimeStateMachine::new()
    }

    #[test]
    fn wire_names_round_trip_in_spec_order() {
        let names = [
            "unavailable",
            "starting",
            "ready",
            "busy",
            "suspended",
            "failed",
        ];
        for (state, name) in [
            RuntimeState::Unavailable,
            RuntimeState::Starting,
            RuntimeState::Ready,
            RuntimeState::Busy,
            RuntimeState::Suspended,
            RuntimeState::Failed,
        ]
        .into_iter()
        .zip(names)
        {
            assert_eq!(state.wire_name(), name);
            assert_eq!(RuntimeState::from_wire_name(name), Some(state));
            assert_eq!(serde_json::to_value(state).unwrap(), Value::from(name));
        }
        assert_eq!(RuntimeState::from_wire_name("READY"), None);
        assert_eq!(RuntimeState::from_wire_name(""), None);
    }

    #[test]
    fn snapshot_is_conditional_per_spec() {
        let mut sm = machine();
        assert_eq!(
            sm.snapshot("mock", "mock").to_json(),
            r#"{"engine":"mock","mode":"mock","state":"unavailable","generation":0}"#
        );
        sm.on_request_start();
        sm.on_engine_ready();
        assert_eq!(sm.snapshot("mock", "mock").generation, 1);
        sm.on_session_started("s1");
        assert_eq!(
            sm.snapshot("mock", "mock").to_json(),
            r#"{"engine":"mock","mode":"mock","state":"busy","generation":1,"activeSessionId":"s1"}"#
        );
        sm.on_failure(GameCoreError::new("runtime_surface_lost", "gone"));
        assert_eq!(
            sm.snapshot("mock", "mock").to_json(),
            r#"{"engine":"mock","mode":"mock","state":"failed","generation":1,"error":{"code":"runtime_surface_lost","message":"gone"}}"#
        );
    }

    #[test]
    fn startup_bumps_generation_once_per_ready() {
        let mut sm = machine();
        sm.on_request_start();
        sm.on_request_start();
        assert_eq!(sm.state(), RuntimeState::Starting);
        sm.on_engine_ready();
        assert_eq!((sm.state(), sm.generation()), (RuntimeState::Ready, 1));
        sm.on_engine_ready();
        assert_eq!(
            (sm.state(), sm.generation()),
            (RuntimeState::Ready, 1),
            "a duplicate ready is a no-op"
        );
        sm.on_request_start();
        assert_eq!(
            sm.state(),
            RuntimeState::Ready,
            "request_start is idempotent past unavailable"
        );
    }

    #[test]
    fn session_lifecycle_sets_and_clears_the_active_id() {
        let mut sm = machine();
        sm.on_session_started("s0");
        assert_eq!(
            sm.active_session_id(),
            None,
            "busy is only entered from ready"
        );
        sm.on_request_start();
        sm.on_engine_ready();
        sm.on_session_started("s1");
        assert_eq!(
            (sm.state(), sm.active_session_id()),
            (RuntimeState::Busy, Some("s1"))
        );
        sm.on_session_started("s2");
        assert_eq!(
            sm.active_session_id(),
            Some("s1"),
            "overlapping start does not replace the id"
        );
        sm.on_session_ended();
        assert_eq!(
            (sm.state(), sm.active_session_id()),
            (RuntimeState::Ready, None)
        );
        sm.on_session_ended();
        assert_eq!(sm.state(), RuntimeState::Ready);
    }

    #[test]
    fn suspend_saves_one_slot_and_resume_restores_it() {
        let mut sm = machine();
        sm.on_request_start();
        sm.on_suspend();
        assert_eq!(
            sm.state(),
            RuntimeState::Starting,
            "pause during starting stays starting"
        );
        sm.on_resume();
        assert_eq!(sm.state(), RuntimeState::Starting);

        sm.on_engine_ready();
        sm.on_suspend();
        assert_eq!(sm.state(), RuntimeState::Suspended);
        sm.on_suspend();
        assert_eq!(sm.state(), RuntimeState::Suspended);
        sm.on_resume();
        assert_eq!(sm.state(), RuntimeState::Ready);

        sm.on_session_started("s1");
        sm.on_suspend();
        assert_eq!(sm.state(), RuntimeState::Suspended);
        assert_eq!(
            sm.active_session_id(),
            Some("s1"),
            "suspend keeps the session"
        );
        sm.on_resume();
        assert_eq!(
            (sm.state(), sm.active_session_id()),
            (RuntimeState::Busy, Some("s1"))
        );
    }

    #[test]
    fn session_ending_while_suspended_neutralizes_the_resume_target() {
        let mut sm = machine();
        sm.on_request_start();
        sm.on_engine_ready();
        sm.on_session_started("s1");
        sm.on_suspend();
        sm.on_session_ended();
        assert_eq!(sm.active_session_id(), None);
        assert_eq!(
            sm.state(),
            RuntimeState::Suspended,
            "still suspended until resumed"
        );
        sm.on_resume();
        assert_eq!(sm.state(), RuntimeState::Ready, "not stale busy");
    }

    #[test]
    fn failure_clears_session_slot_and_ready_recovers_with_a_new_generation() {
        let mut sm = machine();
        sm.on_request_start();
        sm.on_engine_ready();
        sm.on_session_started("s1");
        sm.on_failure(GameCoreError::runtime_unavailable("nope"));
        assert_eq!(sm.state(), RuntimeState::Failed);
        assert_eq!(sm.active_session_id(), None);
        assert_eq!(
            sm.last_error().map(|e| e.code.as_str()),
            Some("runtime_unavailable")
        );
        sm.on_resume();
        assert_eq!(
            sm.state(),
            RuntimeState::Failed,
            "resume does not leave failed"
        );
        sm.on_engine_ready();
        assert_eq!(
            (sm.state(), sm.generation(), sm.last_error()),
            (RuntimeState::Ready, 2, None)
        );
    }

    #[test]
    fn a_late_ready_while_busy_keeps_the_session() {
        let mut sm = machine();
        sm.on_request_start();
        sm.on_engine_ready();
        sm.on_session_started("s1");
        sm.on_engine_ready();
        assert_eq!(
            (sm.state(), sm.active_session_id(), sm.generation()),
            (RuntimeState::Busy, Some("s1"), 1)
        );
    }

    #[test]
    fn a_recreated_engine_is_ready_with_a_new_generation_from_every_idle_state() {
        let mut sm = machine();
        sm.on_engine_recreated_ready();
        assert_eq!(
            sm.state(),
            RuntimeState::Unavailable,
            "no ready without a requested start"
        );
        sm.on_request_start();
        sm.on_engine_recreated_ready();
        assert_eq!(
            (sm.state(), sm.generation()),
            (RuntimeState::Ready, 1),
            "the first ready"
        );
        sm.on_engine_recreated_ready();
        assert_eq!(
            (sm.state(), sm.generation()),
            (RuntimeState::Ready, 2),
            "recreated between sessions"
        );
        sm.on_suspend();
        sm.on_engine_recreated_ready();
        assert_eq!(
            (sm.state(), sm.generation()),
            (RuntimeState::Ready, 3),
            "recreated while hidden is no longer suspended"
        );
        sm.on_resume();
        assert_eq!(
            sm.state(),
            RuntimeState::Ready,
            "the stale resume slot is gone"
        );
        sm.on_session_started("s1");
        sm.on_failure(GameCoreError::new("runtime_recreated", "recreated"));
        sm.on_engine_recreated_ready();
        assert_eq!(
            (sm.state(), sm.generation(), sm.active_session_id()),
            (RuntimeState::Ready, 4, None),
            "after the bridge failed the session"
        );
    }

    #[test]
    fn reset_returns_to_unavailable_but_keeps_the_generation() {
        let mut sm = machine();
        sm.on_request_start();
        sm.on_engine_ready();
        sm.on_session_started("s1");
        sm.on_session_ended();
        sm.on_failure(GameCoreError::new("x", "y"));
        sm.reset();
        assert_eq!(sm.state(), RuntimeState::Unavailable);
        assert_eq!(sm.generation(), 1);
        assert_eq!(sm.last_error(), None);
        sm.on_request_start();
        sm.on_engine_ready();
        assert_eq!(
            sm.generation(),
            2,
            "the next ready after a restart is a new generation"
        );
    }

    #[test]
    fn cancellation_clears_only_the_session() {
        let mut sm = machine();
        sm.on_request_start();
        sm.on_engine_ready();
        sm.on_session_started("s1");
        sm.clear_active_session_for_cancellation();
        assert_eq!(
            (sm.state(), sm.active_session_id()),
            (RuntimeState::Busy, None)
        );
        assert!(!sm.is_busy());
    }
}
