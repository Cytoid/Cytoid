//! The bridge between the host (TSX) and the gameplay engine: one
//! [`SharedBridge`] per app run, holding the v2 runtime state machine, the
//! inbox that carries engine → host envelopes to the engine thread, the
//! `wait_for_ready` waiters and the failure routing; and the per-VM
//! [`Runtime`] with the `"message"` listeners they are fanned out to.
//!
//! # Threads
//!
//! QuickJS, and so every `Callback`, lives on the engine thread. Unity
//! answers from elsewhere — Android's Unity thread through JNI, iOS's main
//! thread through the framework — so everything those threads touch is
//! behind a lock in `SharedBridge`, and they hand envelopes to the engine
//! thread through the inbox, whose waker wakes the engine from any thread;
//! there, a pump task posts them to the listeners.
//!
//! The mock engine always answers on the engine thread (in the JS call, or
//! in a timer task the call started), so its envelopes are posted to the
//! listeners inline and no pump runs: a task the bridge starts through
//! `CallCx::start` counts as work in progress until it ends, and a task
//! that never ends would keep the app from ever being idle (a test on a
//! manual clock waits for that). The pump is started only for the Unity
//! runtime, whose answers come from other threads.
//!
//! # Tasks
//!
//! The Rust-side `spawn` and `Owner` APIs need the Rust component runtime,
//! which a TSX app does not enter: every task is started through
//! [`CallCx::start`] from a module call, or is an `async fn`'s own.
//!
//! # Scoping
//!
//! `Runtime` is a `Local` of the VM: each app run — each `nsh test` engine,
//! each hot reload — gets a fresh state machine, as the spec's "one app
//! lifecycle" means, while the Unity Activity or framework stays resident
//! in the process. JNI callbacks find the current run's bridge through
//! [`with_active`].

use std::{
    cell::{Cell, RefCell},
    collections::VecDeque,
    future::{Future, poll_fn},
    pin::Pin,
    rc::{Rc, Weak},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    task::{Context, Poll, Waker},
    time::Duration,
};

use nsh_core::element::{CallCx, Callback, Delay, Local, Stop, System, run_on_main_thread, timer};
use serde_json::Value;

use crate::{
    failure::{
        GameCoreError, RuntimeFailureTrigger, engine_error_envelope, sanitize_exception_message,
        session_failed_envelope,
    },
    mock_bridge::{Emit, MockGameCoreBridge, Scheduled},
    protocol::{Envelope, SCHEMA, message_type},
    runtime_state::{RuntimeState, RuntimeStateMachine},
};

/// The engine id of the real runtime.
pub const ENGINE_UNITY: &str = "unity";
/// The engine id of the mock runtime.
pub const ENGINE_MOCK: &str = "mock";

/// The envelope id the bridge's own `engine.error` carries.
pub const NATIVE_BRIDGE_ERROR_ID: &str = "native-bridge";

/// Engine → host envelopes kept while no listener is registered, before the
/// oldest are dropped.
pub const INBOX_CAPACITY: usize = 512;

/// A closure the bridge runs on the platform's main thread.
pub type MainThreadTask = Box<dyn FnOnce() + Send + 'static>;
/// A closure the bridge runs on the platform's main thread that can fail.
pub type MainThreadResult = Box<dyn FnOnce() -> Result<(), String> + Send + 'static>;

/// The Unity runtime of a platform (Android's Activity, iOS's framework).
/// Every method makes the closure the bridge runs on the platform's main
/// thread with `run_on_main_thread`; a failure of `send` and `hide_surface`
/// is routed inside the closure through [`SharedBridge::report_native_send_failure`],
/// as the callers get no answer.
pub trait Backend: Send + Sync + 'static {
    /// Starts the Unity runtime, or brings a warm-resident one back; the
    /// engine's own `engine.ready` is awaited separately.
    fn start(&self, shared: &Arc<SharedBridge>) -> MainThreadResult;
    /// Shows the engine surface.
    fn show_surface(&self, shared: &Arc<SharedBridge>) -> MainThreadResult;
    /// Hides the engine surface and restores the host's.
    fn hide_surface(&self, shared: &Arc<SharedBridge>) -> MainThreadTask;
    /// Delivers a host → engine envelope.
    fn send(&self, shared: &Arc<SharedBridge>, json: String) -> MainThreadTask;
}

static BACKEND: OnceLock<Option<Arc<dyn Backend>>> = OnceLock::new();
static ACTIVE: Mutex<Option<Arc<SharedBridge>>> = Mutex::new(None);

#[cfg(target_os = "android")]
mod platform {
    /// Android: the Unity AARs' classes, probed once through JNI.
    pub fn probe() -> Option<std::sync::Arc<dyn super::Backend>> {
        crate::android::backend_if_available()
    }
}

#[cfg(target_os = "ios")]
mod platform {
    /// iOS: `UnityFramework.framework` in the app bundle's `Frameworks`.
    pub fn probe() -> Option<std::sync::Arc<dyn super::Backend>> {
        crate::ios::backend_if_available()
    }
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
mod platform {
    /// Desktop and the web have no Unity runtime: the mock engine.
    pub fn probe() -> Option<std::sync::Arc<dyn super::Backend>> {
        None
    }
}

/// The platform's Unity backend, probed once; `None` without the artifact.
pub fn backend() -> Option<&'static Arc<dyn Backend>> {
    BACKEND.get_or_init(platform::probe).as_ref()
}

/// `"unity"` when the platform has the Unity runtime, else `"mock"`.
pub fn engine_mode() -> &'static str {
    if backend().is_some() {
        ENGINE_UNITY
    } else {
        ENGINE_MOCK
    }
}

/// Runs `f` with the current app run's bridge: what JNI and framework
/// callbacks reach the engine through. `None` when no run is active (the
/// message is dropped, as the engine's own log says).
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
pub fn with_active<R>(f: impl FnOnce(&Arc<SharedBridge>) -> R) -> Option<R> {
    ACTIVE.lock().expect("active bridge lock").as_ref().map(f)
}

/// Engine → host envelopes on their way to the engine thread. Producers
/// push from any thread; the pump receives on the engine thread.
#[derive(Default)]
struct Inbox {
    queue: Mutex<VecDeque<String>>,
    waker: Mutex<Option<Waker>>,
    dropped: AtomicU64,
}

impl Inbox {
    fn push(&self, json: String) {
        {
            let mut queue = self.queue.lock().expect("inbox lock");
            while queue.len() >= INBOX_CAPACITY {
                queue.pop_front();
                self.dropped.fetch_add(1, Ordering::Relaxed);
            }
            queue.push_back(json);
        }
        if let Some(waker) = self.waker.lock().expect("inbox waker lock").take() {
            waker.wake();
        }
    }

    fn poll_recv(&self, cx: &mut Context<'_>) -> Poll<Vec<String>> {
        // The waker is locked before the queue is read, so a push between
        // the two either sees the waker or the next poll sees the message.
        let mut waker = self.waker.lock().expect("inbox waker lock");
        let mut queue = self.queue.lock().expect("inbox lock");
        if queue.is_empty() {
            if !waker.as_ref().is_some_and(|w| w.will_wake(cx.waker())) {
                *waker = Some(cx.waker().clone());
            }
            return Poll::Pending;
        }
        Poll::Ready(std::mem::take(&mut *queue).into())
    }

    /// Takes everything queued, without waiting.
    fn try_take(&self) -> Vec<String> {
        std::mem::take(&mut *self.queue.lock().expect("inbox lock")).into()
    }

    fn len(&self) -> usize {
        self.queue.lock().expect("inbox lock").len()
    }
}

impl Inbox {
    fn recv(&self) -> Recv<'_> {
        Recv(self)
    }
}

/// Receives the next batch of the inbox on the engine thread.
struct Recv<'a>(&'a Inbox);

impl Future for Recv<'_> {
    type Output = Vec<String>;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        self.0.poll_recv(cx)
    }
}

/// The thread-safe half of the bridge: the runtime state machine, the
/// inbox, the `wait_for_ready` waiters and the mock engine. Shared by the
/// per-VM `Runtime`, the pump, the async waits and the platform callbacks.
pub struct SharedBridge {
    engine: &'static str,
    state: Mutex<RuntimeStateMachine>,
    mock: Mutex<MockGameCoreBridge>,
    inbox: Inbox,
    /// The `wait_for_ready` waiters, by id, so that a wait ending by its
    /// timeout — or dropped — takes its waiter back: a stuck engine with
    /// repeated timeouts must not accumulate them.
    ready_waiters: Mutex<Vec<(u64, Waker)>>,
    next_waiter_id: AtomicU64,
    /// The generation the engine last reported in `engine.ready`: a ready of
    /// another generation is a recreated engine, the same one a duplicate.
    engine_generation: Mutex<Option<u64>>,
    /// Set by tests, which have no engine to spawn timers on: the schedule
    /// is kept here for the test to fire.
    deferred: Mutex<Option<Vec<Scheduled>>>,
}

/// A registered `wait_for_ready` waiter, taking itself back when the wait
/// ends — by its timeout, by ready or failure, or by the future being
/// dropped — so a stuck engine with repeated (or abandoned) waits never
/// accumulates waiters.
struct ReadyWaiter<'a> {
    shared: &'a SharedBridge,
    id: Option<u64>,
}

impl Drop for ReadyWaiter<'_> {
    fn drop(&mut self) {
        if let Some(id) = self.id.take() {
            self.shared.unregister_ready_waker(id);
        }
    }
}

impl std::fmt::Debug for SharedBridge {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SharedBridge")
            .field("engine", &self.engine)
            .field("state", &self.state())
            .field(
                "generation",
                &self.state.lock().map(|s| s.generation()).unwrap_or(0),
            )
            .field("inbox", &self.inbox.len())
            .finish_non_exhaustive()
    }
}

/// The lifecycle entry points (`on_suspend`, `on_resume`, `on_surface_destroyed`,
/// `synthesize_runtime_failure`) are the platform modules' (Android's Activity
/// callbacks, iOS's window unload), which desktop builds do not compile.
#[cfg_attr(
    not(any(target_os = "android", target_os = "ios", test)),
    allow(dead_code)
)]
impl SharedBridge {
    /// A bridge for `engine` ([`ENGINE_UNITY`] or [`ENGINE_MOCK`]).
    pub fn new(engine: &'static str) -> Arc<Self> {
        Arc::new(Self {
            engine,
            state: Mutex::new(RuntimeStateMachine::new()),
            mock: Mutex::new(MockGameCoreBridge::new()),
            inbox: Inbox::default(),
            ready_waiters: Mutex::new(Vec::new()),
            next_waiter_id: AtomicU64::new(0),
            engine_generation: Mutex::new(None),
            deferred: Mutex::new(None),
        })
    }

    /// A mock bridge whose scheduled emissions wait for
    /// [`SharedBridge::take_deferred`] instead of a timer, for tests.
    #[cfg(test)]
    pub fn deferring() -> Arc<Self> {
        let shared = Self::new(ENGINE_MOCK);
        *shared.deferred.lock().expect("deferred lock") = Some(Vec::new());
        shared
    }

    /// The emissions waiting in a deferring bridge.
    #[cfg(test)]
    pub fn take_deferred(&self) -> Vec<Scheduled> {
        self.deferred
            .lock()
            .expect("deferred lock")
            .as_mut()
            .map(std::mem::take)
            .unwrap_or_default()
    }

    /// Puts emissions back into a deferring bridge.
    #[cfg(test)]
    pub fn defer(&self, schedule: Vec<Scheduled>) {
        if let Some(deferred) = self.deferred.lock().expect("deferred lock").as_mut() {
            deferred.extend(schedule);
        }
    }

    /// The engine adapter id.
    pub fn engine(&self) -> &'static str {
        self.engine
    }

    /// Whether this run is on the mock engine.
    pub fn is_mock(&self) -> bool {
        self.engine == ENGINE_MOCK
    }

    /// The runtime state.
    pub fn state(&self) -> RuntimeState {
        self.state.lock().expect("state lock").state()
    }

    /// The active session id, if a session is active.
    #[allow(dead_code)] // a platform backend's entry point; not every platform calls each
    pub fn active_session_id(&self) -> Option<String> {
        self.state
            .lock()
            .expect("state lock")
            .active_session_id()
            .map(str::to_owned)
    }

    /// The v2 runtime snapshot as JSON, what `query_runtime_status` returns.
    pub fn snapshot_json(&self) -> String {
        self.state
            .lock()
            .expect("state lock")
            .snapshot(self.engine(), self.engine())
            .to_json()
    }

    /// An engine → host envelope, from any thread. Applies the T3
    /// transitions the envelope means, synthesizes the `session.failed` the
    /// spec requires before a recreating `engine.ready`, wakes the
    /// `wait_for_ready` waiters and queues everything for the listeners.
    pub fn on_inbound(&self, json: &str) {
        let Some(envelope) = Envelope::parse(json) else {
            log::warn!("game core bridge: dropping schema-invalid inbound envelope");
            return;
        };
        let mut first: Option<String> = None;
        {
            let mut sm = self.state.lock().expect("state lock");
            match envelope.kind.as_str() {
                message_type::ENGINE_READY => {
                    let generation = envelope.payload.get("generation").and_then(Value::as_u64);
                    let mut seen = self
                        .engine_generation
                        .lock()
                        .expect("engine generation lock");
                    let recreated = generation.is_none_or(|g| *seen != Some(g));
                    if recreated {
                        *seen = generation;
                        // GENERATION_CHANGE runs BEFORE the ready is applied and
                        // forwarded: the active session's session.failed must
                        // reach the host first, and the new engine's ready makes
                        // the runtime ready again with an incremented generation.
                        if let Some(session) = sm.active_session_id().map(str::to_owned)
                            && let Some(failed) = self.synthesize_locked(
                                &mut sm,
                                RuntimeFailureTrigger::GenerationChange,
                                &session,
                            )
                        {
                            first = Some(failed);
                        }
                        sm.on_engine_recreated_ready();
                    }
                    // A duplicate ready of the generation already up changes nothing.
                }
                message_type::SESSION_STARTED => {
                    if !envelope.id.is_empty() {
                        sm.on_session_started(&envelope.id);
                    }
                }
                message_type::SESSION_RESULT => {
                    // Terminal for every outcome kind, rejected included: the
                    // host entered busy optimistically at session.start.
                    if envelope.id.is_empty()
                        || sm.active_session_id() == Some(envelope.id.as_str())
                    {
                        sm.on_session_ended();
                    }
                }
                message_type::SESSION_FAILED => {
                    match envelope
                        .payload
                        .get("error")
                        .and_then(GameCoreError::from_value)
                    {
                        Some(error) => sm.on_failure(error),
                        None => sm.on_session_ended(),
                    }
                }
                _ => {}
            }
            if self.ready_result_locked(&sm).is_some() {
                self.wake_ready_waiters();
            }
        }
        if let Some(first) = first {
            self.inbox.push(first);
        }
        self.inbox.push(json.to_owned());
        self.dispatch_inline();
    }

    /// Posts the queued envelopes to this run's listeners at once. On the
    /// mock engine every producer runs on the engine thread, where a
    /// `Callback` may be posted, so no task is needed; with nothing queued
    /// before a listener (the usual) the envelopes wait in the inbox for
    /// the first one. Elsewhere (the Unity runtime's threads, or outside an
    /// engine) this is a no-op and the pump does the posting.
    fn dispatch_inline(&self) {
        if !self.is_mock() {
            return;
        }
        ENGINE_RUNTIME.with(|slot| {
            let Some(runtime) = slot
                .borrow()
                .iter()
                .filter_map(Weak::upgrade)
                .find(|runtime| std::ptr::eq(Arc::as_ptr(&runtime.shared), self))
            else {
                return;
            };
            if runtime.listeners.borrow().is_empty() {
                return;
            }
            for json in self.inbox.try_take() {
                for (_, listener) in runtime.listeners.borrow().iter() {
                    listener.post(json.clone());
                }
            }
        })
    }

    /// A host → engine envelope, from the engine thread: what the call
    /// should run ([`Planned`], through [`dispatch`]). The mock engine
    /// answers through its schedule; Unity through the platform backend,
    /// with the session entered optimistically so a send failure right
    /// after `session.start` is routed as the spec requires.
    pub fn plan_outbound(self: &Arc<Self>, json: &str) -> Result<Planned, String> {
        let envelope = Envelope::parse(json).ok_or_else(|| {
            format!(
                "invalid_envelope: not a {SCHEMA} envelope with a string id and an object payload"
            )
        })?;
        if self.is_mock() {
            let schedule = {
                let mut sm = self.state.lock().expect("state lock");
                let mut mock = self.mock.lock().expect("mock lock");
                mock.on_outbound(&mut sm, &envelope)
            };
            return Ok(Planned::Mock(self.schedule(schedule)));
        }
        let backend = backend().expect("a unity bridge has a backend");
        if envelope.kind == message_type::SESSION_START {
            self.state
                .lock()
                .expect("state lock")
                .on_session_started(&envelope.id);
        }
        Ok(Planned::Send(backend.send(self, json.to_owned())))
    }

    /// The engine surface was hidden or the app backgrounded (`onSuspend`).
    #[allow(dead_code)] // a platform backend's entry point; not every platform calls each
    pub fn on_suspend(&self) {
        self.state.lock().expect("state lock").on_suspend();
    }

    /// The engine surface is back (`onResume`).
    #[allow(dead_code)] // a platform backend's entry point; not every platform calls each
    pub fn on_resume(&self) {
        self.state.lock().expect("state lock").on_resume();
    }

    /// The engine surface was destroyed. With a session active that
    /// session fails with `runtime_surface_lost` (the synthesized envelope
    /// reaches the host as any other); otherwise the runtime needs a full
    /// restart and goes back to `unavailable`. Whether a session failed.
    ///
    /// The engine is gone, so the generation it last reported is forgotten
    /// too (lock order as `on_inbound`: `state`, then `engine_generation`):
    /// the next `engine.ready` is a new engine's whatever generation it
    /// says, as a restarted Unity counts from 1 again — kept, that ready
    /// would pass for a duplicate and the runtime would never recover.
    pub fn on_surface_destroyed(&self) -> bool {
        let failed = {
            let mut sm = self.state.lock().expect("state lock");
            *self
                .engine_generation
                .lock()
                .expect("engine generation lock") = None;
            let failed = sm
                .active_session_id()
                .map(str::to_owned)
                .and_then(|session| {
                    self.synthesize_locked(&mut sm, RuntimeFailureTrigger::SurfaceLost, &session)
                });
            if failed.is_none() {
                sm.reset();
            }
            failed
        };
        // Re-entered as the engine's own envelope would be: it fails the
        // runtime (idempotently), wakes the waiters and reaches the listeners.
        if let Some(json) = &failed {
            self.on_inbound(json);
        }
        failed.is_some()
    }

    /// Synthesizes the `session.failed` for `session` — at most once per
    /// session, a no-op once it is no longer the active one — fails the
    /// runtime and delivers the envelope to the host. Whether it did.
    #[allow(dead_code)] // the T4 primitive, kept as the spec names it; the backends route through on_surface_destroyed and report_native_send_failure
    pub fn synthesize_runtime_failure(
        &self,
        trigger: RuntimeFailureTrigger,
        session: &str,
    ) -> bool {
        let failed = {
            let mut sm = self.state.lock().expect("state lock");
            self.synthesize_locked(&mut sm, trigger, session)
        };
        if let Some(json) = failed {
            self.on_inbound(&json);
            true
        } else {
            false
        }
    }

    fn synthesize_locked(
        &self,
        sm: &mut RuntimeStateMachine,
        trigger: RuntimeFailureTrigger,
        session: &str,
    ) -> Option<String> {
        if sm.active_session_id() != Some(session) {
            return None;
        }
        let error = trigger.error();
        let json = session_failed_envelope(session, &error);
        // onFailure clears the active session after moving to failed; the
        // id was captured above. This is the idempotency seam: a second
        // call sees no active session.
        sm.on_failure(error);
        Some(json)
    }

    /// A native-side delivery failure (`UnitySendMessage`, `startActivity`
    /// back to the host): with a session active, ONLY `session.failed` with
    /// `runtime_unreachable`; otherwise ONLY `engine.error` with
    /// `runtime_exception` and a sanitized message. Never both, never a
    /// rethrow, never a stack trace.
    pub fn report_native_send_failure(&self, error_type: &str, message: &str) {
        let json = {
            let mut sm = self.state.lock().expect("state lock");
            match sm.active_session_id().map(str::to_owned) {
                Some(session) => {
                    self.synthesize_locked(&mut sm, RuntimeFailureTrigger::Unreachable, &session)
                }
                None => {
                    let error = GameCoreError::runtime_exception(sanitize_exception_message(
                        error_type, message,
                    ));
                    Some(engine_error_envelope(NATIVE_BRIDGE_ERROR_ID, &error))
                }
            }
        };
        if let Some(json) = json {
            self.on_inbound(&json);
        }
    }

    /// The Unity runtime could not start or load: the same routing as a
    /// send failure, with the error the platform reported. The generation
    /// the engine last reported is forgotten: what comes up after a failed
    /// start is a new engine, whose `engine.ready` must apply (as after
    /// [`Self::on_surface_destroyed`]).
    pub fn report_start_failure(&self, error: GameCoreError) {
        let json = {
            let mut sm = self.state.lock().expect("state lock");
            *self
                .engine_generation
                .lock()
                .expect("engine generation lock") = None;
            match sm.active_session_id().map(str::to_owned) {
                Some(session) => {
                    self.synthesize_locked(&mut sm, RuntimeFailureTrigger::Unreachable, &session)
                }
                None => {
                    sm.on_failure(error.clone());
                    Some(engine_error_envelope(NATIVE_BRIDGE_ERROR_ID, &error))
                }
            }
        };
        if let Some(json) = json {
            self.on_inbound(&json);
        }
    }

    /// The host gives up on the active session — its `health.check`
    /// watchdog timed out — so the runtime is not left `busy` with a
    /// session that will never answer: the bridge forgets the session, the
    /// runtime is `ready` again (from `suspended`, on resume) and the
    /// `wait_for_ready` waiters are woken. A no-op for any other id: a newer
    /// session is never touched by an older one's watchdog.
    pub fn clear_active_session(&self, session_id: &str) {
        let mut sm = self.state.lock().expect("state lock");
        if sm.active_session_id() != Some(session_id) {
            return;
        }
        sm.on_session_ended();
        if self.ready_result_locked(&sm).is_some() {
            self.wake_ready_waiters();
        }
    }

    fn ready_result_locked(&self, sm: &RuntimeStateMachine) -> Option<Result<(), String>> {
        match sm.state() {
            // A hidden engine with no session acknowledged initialization
            // already; showing it resumes the ready state.
            RuntimeState::Ready => Some(Ok(())),
            RuntimeState::Suspended if sm.active_session_id().is_none() => Some(Ok(())),
            RuntimeState::Failed => {
                let error = sm
                    .last_error()
                    .cloned()
                    .unwrap_or_else(|| GameCoreError::new("runtime_failed", "The runtime failed."));
                Some(Err(format!("{}: {}", error.code, error.message)))
            }
            _ => None,
        }
    }

    fn register_ready_waker(&self, waker: &Waker) -> u64 {
        let id = self.next_waiter_id.fetch_add(1, Ordering::Relaxed);
        self.ready_waiters
            .lock()
            .expect("ready waiters lock")
            .push((id, waker.clone()));
        id
    }

    fn unregister_ready_waker(&self, id: u64) {
        self.ready_waiters
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .retain(|(waiter, _)| *waiter != id);
    }

    fn wake_ready_waiters(&self) {
        for (_, waker) in self
            .ready_waiters
            .lock()
            .expect("ready waiters lock")
            .drain(..)
        {
            waker.wake();
        }
    }

    /// Resolves once the engine is ready (or already ready and hidden), or
    /// rejects with `runtime_not_ready` after `timeout` (no timeout: waits
    /// for as long as the run lives), or with the runtime's error when it
    /// failed meanwhile.
    pub async fn wait_for_ready(self: &Arc<Self>, timeout: Option<Duration>) -> Result<(), String> {
        let timeout = timeout.filter(|d| !d.is_zero());
        let mut delay: Option<Pin<Box<Delay>>> = timeout.map(|d| Box::pin(timer(d)));
        let mut waiter = ReadyWaiter {
            shared: self,
            id: None,
        };
        poll_fn(|cx| {
            // Re-register on every pending poll: `wake_ready_waiters` drains
            // the list, so a waiter woken before the state turns Busy again
            // must get a fresh slot (and a fresh waker if the executor moved
            // the task).
            if let Some(id) = waiter.id.take() {
                self.unregister_ready_waker(id);
            }
            if let Some(result) = self.ready_result_locked(&self.state.lock().expect("state lock"))
            {
                return Poll::Ready(result);
            }
            waiter.id = Some(self.register_ready_waker(cx.waker()));
            if let Some(result) = self.ready_result_locked(&self.state.lock().expect("state lock"))
            {
                if let Some(id) = waiter.id.take() {
                    self.unregister_ready_waker(id);
                }
                return Poll::Ready(result);
            }
            if let Some(delay) = delay.as_mut()
                && delay.as_mut().poll(cx).is_ready()
            {
                if let Some(id) = waiter.id.take() {
                    self.unregister_ready_waker(id);
                }
                let ms = timeout.map(|d| d.as_millis()).unwrap_or(0);
                return Poll::Ready(Err(format!(
                    "runtime_not_ready: timed out after {ms} ms waiting for engine.ready"
                )));
            }
            Poll::Pending
        })
        .await
    }

    // --- The mock engine, driven from the engine thread ----------------------

    /// `startRuntime()` on the mock engine: the emissions to start as
    /// tasks ([`start_timers`]).
    pub fn mock_ensure_runtime_started(self: &Arc<Self>) -> Vec<Scheduled> {
        let schedule = {
            let mut sm = self.state.lock().expect("state lock");
            let mut mock = self.mock.lock().expect("mock lock");
            mock.ensure_runtime_started(&mut sm)
        };
        self.schedule(schedule)
    }

    /// `showSurface()` on the mock engine: the emissions to start as tasks.
    pub fn mock_show_surface(self: &Arc<Self>) -> Vec<Scheduled> {
        let schedule = {
            let mut sm = self.state.lock().expect("state lock");
            let mut mock = self.mock.lock().expect("mock lock");
            mock.show_game_surface(&mut sm)
        };
        self.schedule(schedule)
    }

    /// `hideSurface()` on the mock engine.
    pub fn mock_hide_surface(&self) {
        let mut sm = self.state.lock().expect("state lock");
        let mut mock = self.mock.lock().expect("mock lock");
        mock.hide_game_surface(&mut sm);
    }

    /// Applies the mock's `schedule`: what is due now fires at once; what
    /// is not is given back for the caller to start as tasks
    /// ([`start_timers`]). In a deferring bridge everything is kept for the
    /// test instead.
    fn schedule(self: &Arc<Self>, schedule: Vec<Scheduled>) -> Vec<Scheduled> {
        if let Some(deferred) = self.deferred.lock().expect("deferred lock").as_mut() {
            deferred.extend(schedule);
            return Vec::new();
        }
        let mut delayed = Vec::new();
        for scheduled in schedule {
            if scheduled.delay.is_zero() {
                self.fire(scheduled.emit);
            } else {
                delayed.push(scheduled);
            }
        }
        delayed
    }

    fn fire(self: &Arc<Self>, emit: Emit) {
        let json = {
            let mut mock = self.mock.lock().expect("mock lock");
            let sm = self.state.lock().expect("state lock");
            mock.resolve(emit, &sm)
        };
        if let Some(json) = json {
            self.on_inbound(&json);
        }
    }
}

/// One app run's bridge: the shared state and the `"message"` listeners of
/// its VM. A `Local` of the VM, so a new run starts clean.
pub struct Runtime {
    /// The run's thread-safe bridge.
    pub shared: Arc<SharedBridge>,
    listeners: RefCell<Vec<(u64, Callback<String, ()>)>>,
    next_listener: Cell<u64>,
    pumping: Cell<bool>,
    pump_waker: RefCell<Option<Waker>>,
}

impl Default for Runtime {
    fn default() -> Self {
        Self {
            shared: SharedBridge::new(engine_mode()),
            listeners: RefCell::new(Vec::new()),
            next_listener: Cell::new(0),
            pumping: Cell::new(false),
            pump_waker: RefCell::new(None),
        }
    }
}

// nsh_core's macro: on Android every thread-local of a linked crate shares
// one OS TLS key through it.
nsh_core::pooled_thread_local! {
    /// The runs whose `Runtime` lives on this thread: the mock engine's
    /// inline dispatch finds the run an envelope belongs to.
    static ENGINE_RUNTIME: RefCell<Vec<Weak<Runtime>>> = const { RefCell::new(Vec::new()) };
}

impl Local for Runtime {
    fn close(&self) {
        self.listeners.borrow_mut().clear();
        let mut active = ACTIVE.lock().expect("active bridge lock");
        if active
            .as_ref()
            .is_some_and(|active| Arc::ptr_eq(active, &self.shared))
        {
            *active = None;
        }
    }
}

impl Runtime {
    /// The run's runtime; the first call of a run makes it (probing the
    /// platform for Unity once) and makes it the one platform callbacks
    /// reach.
    pub fn get(sys: &System) -> Rc<Self> {
        let runtime = sys.locals.get::<Runtime>();
        *ACTIVE.lock().expect("active bridge lock") = Some(runtime.shared.clone());
        ENGINE_RUNTIME.with(|slot| {
            let mut slot = slot.borrow_mut();
            slot.retain(|weak| weak.upgrade().is_some());
            let known = slot
                .iter()
                .filter_map(Weak::upgrade)
                .any(|known| Rc::ptr_eq(&known, &runtime));
            if !known {
                slot.push(Rc::downgrade(&runtime));
            }
        });
        runtime
    }
}

/// What a host call asks to run: the mock engine's delayed emissions, or a
/// closure for the platform's main thread ([`Backend`]).
#[derive(Default)]
pub enum Planned {
    /// Nothing to run.
    #[default]
    Nothing,
    /// The mock engine's emissions that are not due yet.
    Mock(Vec<Scheduled>),
    /// Starts the Unity runtime; a main-thread failure is a start failure.
    Start(MainThreadResult),
    /// Delivers an envelope to Unity; a main-thread failure is a send failure.
    Send(MainThreadTask),
    /// Hides the Unity surface; a main-thread failure is a send failure.
    Hide(MainThreadTask),
}

/// Starts the mock engine's delayed emissions as tasks of the call.
pub fn start_timers(cx: CallCx<'_>, shared: &Arc<SharedBridge>, delayed: Vec<Scheduled>) {
    for scheduled in delayed {
        let shared = shared.clone();
        cx.start(async move {
            timer(scheduled.delay).await;
            shared.fire(scheduled.emit);
        });
    }
}

/// Runs what a host call planned, as tasks of the call: the mock's timers,
/// or the Unity closure on the platform's main thread, with a failure of
/// the main thread itself routed as the spec requires.
pub fn dispatch(cx: CallCx<'_>, shared: &Arc<SharedBridge>, planned: Planned) {
    match planned {
        Planned::Nothing => {}
        Planned::Mock(delayed) => start_timers(cx, shared, delayed),
        Planned::Start(task) => {
            let shared = shared.clone();
            cx.start(async move {
                match run_on_main_thread(task).await {
                    Ok(Ok(())) => {}
                    Ok(Err(message)) => {
                        shared.report_start_failure(GameCoreError::runtime_unavailable(message))
                    }
                    Err(error) => shared.report_start_failure(GameCoreError::runtime_unavailable(
                        error.to_string(),
                    )),
                }
            });
        }
        Planned::Send(task) | Planned::Hide(task) => {
            let shared = shared.clone();
            cx.start(async move {
                if let Err(error) = run_on_main_thread(task).await {
                    shared.report_native_send_failure("MainThreadError", &error.to_string());
                }
            });
        }
    }
}

/// `startRuntime()`.
pub fn ensure_started(runtime: &Rc<Runtime>, cx: CallCx<'_>) {
    let shared = &runtime.shared;
    if shared.is_mock() {
        start_timers(cx, shared, shared.mock_ensure_runtime_started());
        return;
    }
    // `unavailable → starting`: the engine's `engine.ready` applies from
    // `starting` (and `failed`), never from `unavailable`.
    shared.state.lock().expect("state lock").on_request_start();
    let backend = backend().expect("a unity bridge has a backend");
    dispatch(cx, shared, Planned::Start(backend.start(shared)));
}

/// `showSurface()`: brings the engine surface up. A promise: rejected with
/// `unity_launch_failed` when the platform cannot.
pub fn show_surface(runtime: &Rc<Runtime>, cx: CallCx<'_>) -> nsh_core::element::Later<()> {
    let shared = &runtime.shared;
    shared.state.lock().expect("state lock").on_request_start();
    if shared.is_mock() {
        start_timers(cx, shared, shared.mock_show_surface());
        return nsh_core::element::Later::new(async { Ok::<(), String>(()) });
    }
    let backend = backend().expect("a unity bridge has a backend");
    let task = backend.show_surface(shared);
    let shared = shared.clone();
    nsh_core::element::Later::new(async move {
        match run_on_main_thread(task).await {
            Ok(Ok(())) => Ok(()),
            Ok(Err(message)) => {
                shared.report_start_failure(GameCoreError::runtime_unavailable(message.clone()));
                Err(format!("unity_launch_failed: {message}"))
            }
            Err(error) => {
                shared.report_start_failure(GameCoreError::runtime_unavailable(error.to_string()));
                Err(format!("unity_launch_failed: {error}"))
            }
        }
    })
}

/// `hideSurface()`.
pub fn hide_surface(runtime: &Rc<Runtime>, cx: CallCx<'_>) {
    let shared = &runtime.shared;
    if shared.is_mock() {
        shared.mock_hide_surface();
        return;
    }
    let backend = backend().expect("a unity bridge has a backend");
    dispatch(cx, shared, Planned::Hide(backend.hide_surface(shared)));
}

/// `send(envelope)`: a host → engine envelope.
pub fn send(runtime: &Rc<Runtime>, envelope_json: &str, cx: CallCx<'_>) -> Result<(), String> {
    let planned = runtime.shared.plan_outbound(envelope_json)?;
    dispatch(cx, &runtime.shared, planned);
    Ok(())
}

/// `on("message", listener)`: the engine → host envelopes of this run,
/// starting with those that arrived before the first listener. Returns the
/// function that stops listening. The listener lives with what owns the
/// call in JS (a component), as every `on` does.
pub fn on_message(
    runtime: &Rc<Runtime>,
    event: &str,
    listener: Callback<String, ()>,
    cx: CallCx<'_>,
) -> Result<Stop, String> {
    if event != "message" {
        return Err(format!(
            "unknown_event: `{event}` is not an event of UnityEngine.on (\"message\")"
        ));
    }
    let id = runtime.next_listener.get();
    runtime.next_listener.set(id.wrapping_add(1));
    runtime.listeners.borrow_mut().push((id, listener));
    if let Some(waker) = runtime.pump_waker.borrow_mut().take() {
        waker.wake();
    }
    // What arrived before the first listener goes to it now (on the mock
    // engine this is also how every later envelope arrives).
    runtime.shared.dispatch_inline();
    // The Unity runtime answers from its own threads: a pump on the engine
    // thread posts those. It lasts the run, and counts as work in progress
    // the while, which is why the mock engine has none.
    if !runtime.shared.is_mock() && !runtime.pumping.replace(true) {
        let weak = Rc::downgrade(runtime);
        let shared = runtime.shared.clone();
        cx.start(pump(weak, shared));
    }
    let weak = Rc::downgrade(runtime);
    Ok(Stop::new(move || {
        if let Some(runtime) = weak.upgrade() {
            runtime.listeners.borrow_mut().retain(|(i, _)| *i != id);
        }
    }))
}

/// The engine thread's fan-out for a runtime answering from other threads:
/// waits for a listener, then posts every queued envelope to every
/// listener, in arrival order, until the run ends.
async fn pump(runtime: Weak<Runtime>, shared: Arc<SharedBridge>) {
    loop {
        let Some(runtime) = runtime.upgrade() else {
            return;
        };
        if runtime.listeners.borrow().is_empty() {
            poll_fn(|cx| {
                if !runtime.listeners.borrow().is_empty() {
                    return Poll::Ready(());
                }
                let mut slot = runtime.pump_waker.borrow_mut();
                if !slot.as_ref().is_some_and(|w| w.will_wake(cx.waker())) {
                    *slot = Some(cx.waker().clone());
                }
                if !runtime.listeners.borrow().is_empty() {
                    Poll::Ready(())
                } else {
                    Poll::Pending
                }
            })
            .await;
        }
        for json in shared.inbox.recv().await {
            for (_, listener) in runtime.listeners.borrow().iter() {
                listener.post(json.clone());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn noop_cx() -> Context<'static> {
        Context::from_waker(Waker::noop())
    }

    fn mock() -> Arc<SharedBridge> {
        SharedBridge::deferring()
    }

    /// Plans a host → engine envelope as `send` does, keeping the mock's
    /// schedule deferred for the test to fire.
    fn outbound(shared: &Arc<SharedBridge>, json: &str) -> Result<(), String> {
        match shared.plan_outbound(json)? {
            Planned::Mock(deferred) => {
                shared.defer(deferred);
                Ok(())
            }
            Planned::Nothing => Ok(()),
            Planned::Start(_) | Planned::Send(_) | Planned::Hide(_) => {
                panic!("a mock bridge plans no main-thread work")
            }
        }
    }

    /// Fires the deferred emissions `keep` selects (all by default).
    fn fire_deferred(shared: &Arc<SharedBridge>, fire: impl Fn(&Scheduled) -> bool) {
        let mut kept = Vec::new();
        for scheduled in shared.take_deferred() {
            if fire(&scheduled) {
                shared.fire(scheduled.emit);
            } else {
                kept.push(scheduled);
            }
        }
        shared.defer(kept);
    }

    /// Drives the mock's ready path synchronously.
    fn ready(shared: &Arc<SharedBridge>) {
        shared.mock_ensure_runtime_started();
        assert_eq!(shared.state(), RuntimeState::Starting);
        fire_deferred(shared, |_| true);
        assert_eq!(shared.state(), RuntimeState::Ready);
    }

    fn drain(shared: &SharedBridge) -> Vec<Envelope> {
        let mut cx = noop_cx();
        match Pin::new(&mut Recv(&shared.inbox)).poll(&mut cx) {
            Poll::Ready(list) => list
                .iter()
                .map(|j| Envelope::parse(j).expect("envelopes"))
                .collect(),
            Poll::Pending => Vec::new(),
        }
    }

    fn start(session: &str) -> String {
        Envelope::new(
            session,
            message_type::SESSION_START,
            json!({
                "mode": "ranked",
                "level": { "meta": { "id": "l", "charts": [{"type": "hard"}] }, "selectedDifficulty": "hard" },
                "mods": [],
                "settings": { "profile": {}, "runtime": {}, "visual": {}, "audio": {}, "noteStyle": {} },
                "options": { "recordPlayEvents": false }
            }),
        )
        .to_json()
    }

    #[test]
    fn snapshot_and_mode_follow_the_engine() {
        let shared = mock();
        assert_eq!(shared.engine(), "mock");
        assert!(shared.is_mock());
        assert_eq!(
            shared.snapshot_json(),
            r#"{"engine":"mock","mode":"mock","state":"unavailable","generation":0}"#
        );
        assert_eq!(
            format!("{shared:?}"),
            "SharedBridge { engine: \"mock\", state: Unavailable, generation: 0, inbox: 0, .. }"
        );
    }

    #[test]
    fn inbound_ready_ready_and_inboxes_the_envelope() {
        let shared = mock();
        shared.mock_ensure_runtime_started();
        fire_deferred(&shared, |_| false);
        let ready = Envelope::new(
            "r",
            message_type::ENGINE_READY,
            json!({"engine": "mock", "generation": 1}),
        )
        .to_json();
        shared.on_inbound(&ready);
        assert_eq!(shared.state(), RuntimeState::Ready);
        let got = drain(&shared);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].kind, "engine.ready");
        assert!(drain(&shared).is_empty(), "drained");
        shared.on_inbound("not an envelope");
        assert!(
            drain(&shared).is_empty(),
            "schema-invalid inbound is dropped"
        );
    }

    #[test]
    fn mock_session_runs_through_outbound_and_inbound() {
        let shared = mock();
        ready(&shared);
        outbound(&shared, &start("s1")).unwrap();
        assert_eq!(shared.state(), RuntimeState::Busy);
        assert_eq!(shared.active_session_id().as_deref(), Some("s1"));
        fire_deferred(&shared, |s| s.delay.is_zero());
        let got = drain(&shared);
        assert_eq!(
            got.iter().map(|e| e.kind.as_str()).collect::<Vec<_>>(),
            ["engine.ready", "session.started"]
        );
        // The mock's own result, when its time comes, ends the session.
        fire_deferred(&shared, |s| matches!(s.emit, Emit::Result { .. }));
        assert_eq!(shared.state(), RuntimeState::Ready);
        assert_eq!(shared.active_session_id(), None);
        fire_deferred(&shared, |_| true);
        assert!(
            shared.plan_outbound("{}").is_err(),
            "a non-envelope is refused"
        );
    }

    #[test]
    fn recreating_engine_fails_the_active_session_before_the_ready() {
        let shared = mock();
        ready(&shared);
        drain(&shared);
        outbound(&shared, &start("s1")).unwrap();
        assert_eq!(shared.state(), RuntimeState::Busy);
        fire_deferred(&shared, |s| s.delay.is_zero());
        drain(&shared);
        let again = Envelope::new(
            "r2",
            message_type::ENGINE_READY,
            json!({"engine": "mock", "generation": 2}),
        )
        .to_json();
        shared.on_inbound(&again);
        assert_eq!(shared.state(), RuntimeState::Ready, "the engine recovered");
        assert_eq!(shared.active_session_id(), None);
        let got = drain(&shared);
        assert_eq!(
            got.iter().map(|e| e.kind.as_str()).collect::<Vec<_>>(),
            ["session.failed", "engine.ready"]
        );
        assert_eq!(got[0].id, "s1");
        assert_eq!(got[0].payload["error"]["code"], "runtime_recreated");
        // The first ready of a run recreates nothing.
        shared.on_inbound(&again);
        assert_eq!(
            drain(&shared)
                .iter()
                .map(|e| e.kind.as_str())
                .collect::<Vec<_>>(),
            ["engine.ready"]
        );
    }

    #[test]
    fn surface_destroyed_fails_the_session_or_resets() {
        let shared = mock();
        ready(&shared);
        outbound(&shared, &start("s1")).unwrap();
        fire_deferred(&shared, |s| s.delay.is_zero());
        drain(&shared);
        assert!(shared.on_surface_destroyed(), "a session was active");
        assert_eq!(shared.state(), RuntimeState::Failed);
        let got = drain(&shared);
        assert_eq!(
            got.iter().map(|e| e.kind.as_str()).collect::<Vec<_>>(),
            ["session.failed"]
        );
        assert_eq!(got[0].payload["error"]["code"], "runtime_surface_lost");
        assert!(!shared.on_surface_destroyed(), "no session: reset instead");
        assert_eq!(shared.state(), RuntimeState::Unavailable);
    }

    #[test]
    fn native_send_failures_route_to_session_failed_or_engine_error_never_both() {
        let shared = mock();
        ready(&shared);
        drain(&shared);
        shared.report_native_send_failure(
            "InvocationTargetException",
            "UnitySendMessage failed\n\tat com.unity3d.player.UnityPlayer",
        );
        assert_eq!(
            shared.state(),
            RuntimeState::Ready,
            "no session: the runtime stays"
        );
        let got = drain(&shared);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].kind, "engine.error");
        assert_eq!(got[0].id, "native-bridge");
        assert_eq!(got[0].payload["error"]["code"], "runtime_exception");
        assert_eq!(
            got[0].payload["error"]["message"],
            "InvocationTargetException: UnitySendMessage failed"
        );

        outbound(&shared, &start("s1")).unwrap();
        fire_deferred(&shared, |s| s.delay.is_zero());
        drain(&shared);
        shared.report_native_send_failure("UnsatisfiedLinkError", "libunity.so not found");
        assert_eq!(shared.state(), RuntimeState::Failed);
        assert_eq!(shared.active_session_id(), None);
        let got = drain(&shared);
        assert_eq!(
            got.iter().map(|e| e.kind.as_str()).collect::<Vec<_>>(),
            ["session.failed"]
        );
        assert_eq!(got[0].id, "s1");
        assert_eq!(got[0].payload["error"]["code"], "runtime_unreachable");
        // Idempotent: the session is gone, nothing more is synthesized.
        assert!(
            !shared.synthesize_runtime_failure(RuntimeFailureTrigger::Unreachable, "s1"),
            "idempotent"
        );
        assert!(drain(&shared).is_empty());
    }

    #[test]
    fn inbound_session_failed_and_started_apply_the_state_machine() {
        let shared = mock();
        ready(&shared);
        drain(&shared);
        let started = Envelope::new("s1", message_type::SESSION_STARTED, json!({})).to_json();
        shared.on_inbound(&started);
        assert_eq!(shared.state(), RuntimeState::Busy);
        let failed = Envelope::new(
            "s1",
            message_type::SESSION_FAILED,
            json!({"error": {"code": "runtime_exception", "message": "boom"}}),
        )
        .to_json();
        shared.on_inbound(&failed);
        assert_eq!(shared.state(), RuntimeState::Failed);
        assert_eq!(
            shared.snapshot_json(),
            r#"{"engine":"mock","mode":"mock","state":"failed","generation":1,"error":{"code":"runtime_exception","message":"boom"}}"#
        );
    }

    #[test]
    fn wait_for_ready_answers_from_the_state_without_a_runtime() {
        let shared = mock();
        let mut pending = Box::pin(shared.wait_for_ready(None));
        assert!(
            pending.as_mut().poll(&mut noop_cx()).is_pending(),
            "unavailable: waits"
        );
        assert_eq!(
            shared.ready_waiters.lock().unwrap().len(),
            1,
            "the waiter is registered"
        );
        shared.mock_ensure_runtime_started();
        fire_deferred(&shared, |_| true);
        assert!(
            shared.ready_waiters.lock().unwrap().is_empty(),
            "ready woke the waiter"
        );
        assert_eq!(
            Box::pin(shared.wait_for_ready(None))
                .as_mut()
                .poll(&mut noop_cx()),
            Poll::Ready(Ok(()))
        );
        assert_eq!(
            Box::pin(shared.wait_for_ready(Some(Duration::ZERO)))
                .as_mut()
                .poll(&mut noop_cx()),
            Poll::Ready(Ok(())),
            "a zero timeout is no timeout"
        );
        shared.on_surface_destroyed();
        assert_eq!(shared.state(), RuntimeState::Unavailable);
        assert!(
            Box::pin(shared.wait_for_ready(None))
                .as_mut()
                .poll(&mut noop_cx())
                .is_pending()
        );
        shared.on_inbound(
            &Envelope::new(
                "s",
                message_type::SESSION_FAILED,
                json!({"error": {"code": "engine_exception", "message": "boom"}}),
            )
            .to_json(),
        );
        assert_eq!(
            Box::pin(shared.wait_for_ready(None))
                .as_mut()
                .poll(&mut noop_cx()),
            Poll::Ready(Err("engine_exception: boom".to_owned()))
        );
    }

    #[tokio::test]
    async fn timed_out_or_dropped_ready_waits_take_their_waiter_back() {
        let shared = mock();
        for _ in 0..3 {
            let error = shared
                .wait_for_ready(Some(Duration::from_millis(20)))
                .await
                .unwrap_err();
            assert!(
                error.starts_with("runtime_not_ready: timed out after 20 ms"),
                "{error}"
            );
            assert!(
                shared.ready_waiters.lock().unwrap().is_empty(),
                "a timed-out waiter leaks"
            );
        }
        shared.mock_ensure_runtime_started();
        assert!(
            shared
                .wait_for_ready(Some(Duration::from_millis(20)))
                .await
                .is_err()
        );
        assert!(shared.ready_waiters.lock().unwrap().is_empty());
        // Dropped while pending (the caller went away): the waiter goes too.
        let mut pending = Box::pin(shared.wait_for_ready(None));
        assert!(pending.as_mut().poll(&mut noop_cx()).is_pending());
        assert_eq!(shared.ready_waiters.lock().unwrap().len(), 1);
        drop(pending);
        assert!(shared.ready_waiters.lock().unwrap().is_empty());
        // Two waits at once: the ready wakes both and leaves nothing behind.
        let mut first = Box::pin(shared.wait_for_ready(None));
        let mut second = Box::pin(shared.wait_for_ready(None));
        assert!(first.as_mut().poll(&mut noop_cx()).is_pending());
        assert!(second.as_mut().poll(&mut noop_cx()).is_pending());
        assert_eq!(shared.ready_waiters.lock().unwrap().len(), 2);
        fire_deferred(&shared, |_| true);
        assert!(shared.ready_waiters.lock().unwrap().is_empty());
        assert_eq!(second.as_mut().poll(&mut noop_cx()), Poll::Ready(Ok(())));
    }

    #[test]
    fn waiter_woken_before_busy_reregisters_on_pending_repoll() {
        let shared = mock();
        shared.mock_ensure_runtime_started();
        let mut waiter = Box::pin(shared.wait_for_ready(None));
        assert!(waiter.as_mut().poll(&mut noop_cx()).is_pending());
        assert_eq!(shared.ready_waiters.lock().unwrap().len(), 1);
        // `engine.ready` drains the waiter list, then another caller grabs the
        // session before this waiter is re-polled.
        fire_deferred(&shared, |_| true);
        assert!(shared.ready_waiters.lock().unwrap().is_empty());
        outbound(&shared, &start("s1")).unwrap();
        assert_eq!(shared.state(), RuntimeState::Busy);
        // Re-polling sees Busy -> Pending and must put the waiter back in the
        // list so the session finishing wakes it instead of hanging forever.
        assert!(waiter.as_mut().poll(&mut noop_cx()).is_pending());
        assert_eq!(shared.ready_waiters.lock().unwrap().len(), 1);
        // Finish the session: returns to Ready, wakes and drains the waiter.
        fire_deferred(&shared, |_| true);
        assert_eq!(shared.state(), RuntimeState::Ready);
        assert!(shared.ready_waiters.lock().unwrap().is_empty());
        assert_eq!(waiter.as_mut().poll(&mut noop_cx()), Poll::Ready(Ok(())));
    }

    #[test]
    fn inbox_keeps_order_and_wakes_its_reader() {
        let inbox = Inbox::default();
        let mut cx = noop_cx();
        assert!(inbox.poll_recv(&mut cx).is_pending());
        assert!(inbox.waker.lock().unwrap().is_some());
        inbox.push("a".to_owned());
        assert!(inbox.waker.lock().unwrap().is_none(), "the wake was taken");
        inbox.push("b".to_owned());
        assert_eq!(inbox.len(), 2);
        let Poll::Ready(batch) = inbox.poll_recv(&mut noop_cx()) else {
            panic!("ready")
        };
        assert_eq!(batch, ["a", "b"]);
        assert_eq!(inbox.len(), 0);
        for i in 0..INBOX_CAPACITY + 3 {
            inbox.push(i.to_string());
        }
        assert_eq!(inbox.len(), INBOX_CAPACITY);
        assert_eq!(inbox.dropped.load(Ordering::Relaxed), 3);
    }

    #[test]
    fn suspend_and_resume_follow_the_activity_lifecycle() {
        let shared = mock();
        ready(&shared);
        shared.on_suspend();
        assert_eq!(shared.state(), RuntimeState::Suspended);
        assert_eq!(
            Box::pin(shared.wait_for_ready(None))
                .as_mut()
                .poll(&mut noop_cx()),
            Poll::Ready(Ok(())),
            "hidden with no session is ready to show"
        );
        outbound(&shared, &start("s1")).unwrap();
        assert_eq!(
            shared.state(),
            RuntimeState::Suspended,
            "busy is only entered from ready"
        );
        shared.on_resume();
        assert_eq!(shared.state(), RuntimeState::Ready);
        outbound(&shared, &start("s1")).unwrap();
        shared.on_suspend();
        assert_eq!(
            (shared.state(), shared.active_session_id().as_deref()),
            (RuntimeState::Suspended, Some("s1"))
        );
        shared.on_resume();
        assert_eq!(shared.state(), RuntimeState::Busy);
    }

    fn generation(shared: &SharedBridge) -> u64 {
        serde_json::from_str::<Value>(&shared.snapshot_json()).unwrap()["generation"]
            .as_u64()
            .unwrap()
    }

    fn engine_ready(id: &str, generation: u64) -> String {
        Envelope::new(
            id,
            message_type::ENGINE_READY,
            json!({ "engine": "mock", "generation": generation }),
        )
        .to_json()
    }

    #[test]
    fn a_restarted_engine_ready_applies_after_an_idle_surface_loss() {
        let shared = mock();
        ready(&shared);
        drain(&shared);
        assert_eq!(generation(&shared), 1);
        assert!(!shared.on_surface_destroyed(), "idle: reset, no failure");
        assert_eq!(shared.state(), RuntimeState::Unavailable);
        assert_eq!(
            *shared.engine_generation.lock().unwrap(),
            None,
            "the destroyed engine's generation is forgotten"
        );
        // The host asks for the runtime again; the new engine counts from 1.
        shared.mock_ensure_runtime_started();
        assert_eq!(shared.state(), RuntimeState::Starting);
        fire_deferred(&shared, |_| false);
        shared.on_inbound(&engine_ready("r2", 1));
        assert_eq!(shared.state(), RuntimeState::Ready, "the ready applies");
        assert_eq!(generation(&shared), 2, "the host's generation moves on");
        assert_eq!(
            drain(&shared)
                .iter()
                .map(|e| e.kind.as_str())
                .collect::<Vec<_>>(),
            ["engine.ready"],
            "no session failed: none was active"
        );
        assert_eq!(
            Box::pin(shared.wait_for_ready(None))
                .as_mut()
                .poll(&mut noop_cx()),
            Poll::Ready(Ok(()))
        );
        // From here on the same generation is the duplicate it is.
        shared.on_inbound(&engine_ready("r3", 1));
        assert_eq!(generation(&shared), 2, "a duplicate ready changes nothing");
    }

    #[test]
    fn a_restarted_engine_ready_recovers_a_runtime_failed_by_surface_loss() {
        let shared = mock();
        ready(&shared);
        outbound(&shared, &start("s1")).unwrap();
        fire_deferred(&shared, |s| s.delay.is_zero());
        drain(&shared);
        assert!(shared.on_surface_destroyed(), "the session failed");
        assert_eq!(shared.state(), RuntimeState::Failed);
        assert_eq!(*shared.engine_generation.lock().unwrap(), None);
        let got = drain(&shared);
        assert_eq!(got[0].kind, "session.failed");
        assert_eq!(got[0].payload["error"]["code"], "runtime_surface_lost");
        // Kept, the seen generation would make this ready a duplicate and
        // the runtime would stay failed for the rest of the run.
        shared.on_inbound(&engine_ready("r2", 1));
        assert_eq!(shared.state(), RuntimeState::Ready, "the runtime recovers");
        assert_eq!(shared.active_session_id(), None);
        assert_eq!(generation(&shared), 2);
        assert_eq!(
            drain(&shared)
                .iter()
                .map(|e| e.kind.as_str())
                .collect::<Vec<_>>(),
            ["engine.ready"],
            "the session failed once, at the surface loss"
        );
        assert_eq!(
            Box::pin(shared.wait_for_ready(None))
                .as_mut()
                .poll(&mut noop_cx()),
            Poll::Ready(Ok(()))
        );
    }

    #[test]
    fn a_start_failure_forgets_the_generation_so_the_next_ready_recovers() {
        let shared = mock();
        ready(&shared);
        drain(&shared);
        shared.report_start_failure(GameCoreError::runtime_unavailable(
            "no activity in front to launch Unity from",
        ));
        assert_eq!(shared.state(), RuntimeState::Failed);
        assert_eq!(*shared.engine_generation.lock().unwrap(), None);
        let got = drain(&shared);
        assert_eq!(got[0].kind, "engine.error");
        assert_eq!(got[0].payload["error"]["code"], "runtime_unavailable");
        // The host retries and the engine comes up, counting from 1 again.
        shared.on_inbound(&engine_ready("r2", 1));
        assert_eq!(shared.state(), RuntimeState::Ready);
        assert_eq!(generation(&shared), 2);
        assert_eq!(
            drain(&shared)
                .iter()
                .map(|e| e.kind.as_str())
                .collect::<Vec<_>>(),
            ["engine.ready"]
        );
    }

    #[test]
    fn clearing_the_active_session_frees_a_runtime_the_watchdog_gave_up_on() {
        let shared = mock();
        ready(&shared);
        outbound(&shared, &start("s1")).unwrap();
        fire_deferred(&shared, |s| s.delay.is_zero());
        drain(&shared);
        assert_eq!(shared.state(), RuntimeState::Busy);
        // Another id is not the active session: nothing changes.
        shared.clear_active_session("other");
        assert_eq!(shared.active_session_id().as_deref(), Some("s1"));
        assert_eq!(shared.state(), RuntimeState::Busy);
        shared.clear_active_session("s1");
        assert_eq!(shared.active_session_id(), None);
        assert_eq!(shared.state(), RuntimeState::Ready);
        shared.on_suspend();
        assert_eq!(shared.state(), RuntimeState::Suspended);
        shared.on_resume();
        assert_eq!(shared.state(), RuntimeState::Ready);
        assert_eq!(
            Box::pin(shared.wait_for_ready(None))
                .as_mut()
                .poll(&mut noop_cx()),
            Poll::Ready(Ok(())),
            "no stuck busy: ready at once"
        );
        // Again: nothing left to clear.
        shared.clear_active_session("s1");
        assert_eq!(shared.state(), RuntimeState::Ready);
        // Suspended with the session (the Activity paused mid-play): the
        // session goes, resume lands on ready, and a waiter is woken.
        outbound(&shared, &start("s2")).unwrap();
        fire_deferred(&shared, |s| s.delay.is_zero());
        drain(&shared);
        shared.on_suspend();
        let mut waiter = Box::pin(shared.wait_for_ready(None));
        assert!(waiter.as_mut().poll(&mut noop_cx()).is_pending());
        assert_eq!(shared.ready_waiters.lock().unwrap().len(), 1);
        shared.clear_active_session("s2");
        assert_eq!(shared.active_session_id(), None);
        assert!(
            shared.ready_waiters.lock().unwrap().is_empty(),
            "the waiter is woken"
        );
        assert_eq!(waiter.as_mut().poll(&mut noop_cx()), Poll::Ready(Ok(())));
        shared.on_resume();
        assert_eq!(shared.state(), RuntimeState::Ready, "not a stale busy");
        // The mock's own late emissions for the cleared session are dropped.
        fire_deferred(&shared, |_| true);
        assert_eq!(shared.state(), RuntimeState::Ready);
        assert!(drain(&shared).is_empty());
    }

    #[test]
    fn without_a_run_there_is_no_active_bridge() {
        let before = ACTIVE.lock().unwrap().is_some();
        if !before {
            assert!(with_active(|_| 1).is_none());
        }
    }
}
