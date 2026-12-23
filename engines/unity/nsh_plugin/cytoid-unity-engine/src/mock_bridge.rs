//! The mock engine (`docs/host-protocol-v2.md` § Mock Runtime Requirements):
//! the same protocol semantics as Unity without scoring, a VFS or
//! rendering, so a host without the Unity artifact — a desktop `nsh check`
//! or `nsh test`, an iOS Simulator — exercises the real wire.
//!
//! Pure: a call returns what to emit and when ([`Scheduled`]); the bridge
//! owns the clock and feeds emissions back through [`MockGameCoreBridge::resolve`].
//! It drives the shared [`RuntimeStateMachine`] directly, exactly as the
//! engine's envelopes would.

use std::{
    collections::{HashMap, HashSet, VecDeque},
    time::Duration,
};

use serde_json::{Map, Value, json};

use crate::{
    failure::{GameCoreError, engine_error_envelope},
    protocol::{Envelope, message_type, new_id, now_ms},
    runtime_state::{RuntimeState, RuntimeStateMachine},
};

/// How long after `startRuntime()` the mock engine reports ready.
pub const READY_DELAY: Duration = Duration::from_millis(150);
/// How long a mock session plays before its `session.result`.
pub const RESULT_DELAY: Duration = Duration::from_millis(900);
/// How long after `session.started` the sample `logs.batch` arrives.
pub const LOGS_DELAY: Duration = Duration::from_millis(600);

/// The engine id and mode the mock reports; it never pretends to be Unity.
pub const ENGINE_ID: &str = "mock";
/// The `engineVersion` the mock reports.
pub const ENGINE_VERSION: &str = "cytoid-unity-engine-mock";

/// Something the bridge emits for the mock, after `delay`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Scheduled {
    /// How long to wait first.
    pub delay: Duration,
    /// What to emit then.
    pub emit: Emit,
}

/// What the mock asks the bridge to emit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Emit {
    /// A ready envelope for this engine, built when it fires so the state
    /// machine is still `starting` (a stale timer while busy emits nothing).
    EngineReady,
    /// The terminal result prepared for `session`, if it is still active.
    Result { session: String },
    /// A sample `logs.batch` bound to `session`, if it is still active.
    SampleLogs { session: String },
    /// This envelope as it is.
    Now(String),
}

/// The session modes the mock accepts (v2 § Session Modes).
pub const MODES: [&str; 5] = [
    "ranked",
    "practice",
    "calibration",
    "globalCalibration",
    "tier",
];
/// The auto-class mods, which suppress telemetry (v2 § Auto-class Recording Rule).
pub const AUTO_CLASS_MODS: [&str; 4] = ["auto", "autoDrag", "autoHold", "autoFlick"];
/// Every mod id the wire knows.
pub const MODS: [&str; 15] = [
    "flipX",
    "flipY",
    "flipAll",
    "slow",
    "fast",
    "fc",
    "ap",
    "hard",
    "exHard",
    "hideScanline",
    "hideNotes",
    "autoDrag",
    "autoHold",
    "autoFlick",
    "auto",
];

/// The five settings groups of a full snapshot.
pub const SETTINGS_GROUPS: [&str; 5] = ["profile", "runtime", "visual", "audio", "noteStyle"];

/// How many recently ended sessions the mock remembers, so a late cancel for
/// one of them is `not_active` rather than `unknown_session`.
const ENDED_CAPACITY: usize = 64;

#[derive(Debug)]
struct Pending {
    mode: String,
    mods: Vec<String>,
    result: String,
}

/// The mock engine's own bookkeeping; the lifecycle lives in the state
/// machine it is handed.
#[derive(Debug, Default)]
pub struct MockGameCoreBridge {
    pending: HashMap<String, Pending>,
    /// Sessions whose cancel was issued and has not completed yet. A mock
    /// cancel completes within the call that issues it, so this is emptied
    /// again before `session_cancel` returns: it is kept for the spec's
    /// `already_cancelling` row (a cancel that is genuinely in flight) and
    /// never grows.
    cancelling: HashSet<String>,
    /// Recently ended sessions (by result, cancel or rejection), for
    /// `not_active` cancels (bounded to [`ENDED_CAPACITY`]).
    ended: VecDeque<String>,
    /// A ready timer is pending: `engine.ready` comes once per startup.
    ready_pending: bool,
}

impl MockGameCoreBridge {
    /// A fresh mock engine.
    pub fn new() -> Self {
        Self::default()
    }

    /// `startRuntime()`: `unavailable → starting`, then an `engine.ready`
    /// after [`READY_DELAY`] if the engine was not up already.
    pub fn ensure_runtime_started(&mut self, sm: &mut RuntimeStateMachine) -> Vec<Scheduled> {
        sm.on_request_start();
        if sm.state() == RuntimeState::Starting && !self.ready_pending {
            self.ready_pending = true;
            vec![Scheduled {
                delay: READY_DELAY,
                emit: Emit::EngineReady,
            }]
        } else {
            Vec::new()
        }
    }

    /// `showSurface()`: a hidden engine resumes, then startup as usual.
    pub fn show_game_surface(&mut self, sm: &mut RuntimeStateMachine) -> Vec<Scheduled> {
        if sm.state() == RuntimeState::Suspended {
            sm.on_resume();
        }
        self.ensure_runtime_started(sm)
    }

    /// `hideSurface()`: `ready|busy → suspended`.
    pub fn hide_game_surface(&mut self, sm: &mut RuntimeStateMachine) {
        sm.on_suspend();
    }

    /// A host → engine envelope. Unknown types are ignored (the engine
    /// forwards everything else untouched; the mock has nothing to forward to).
    pub fn on_outbound(
        &mut self,
        sm: &mut RuntimeStateMachine,
        envelope: &Envelope,
    ) -> Vec<Scheduled> {
        match envelope.kind.as_str() {
            message_type::SESSION_START => self.session_start(sm, envelope),
            message_type::SESSION_CANCEL => vec![Scheduled {
                delay: Duration::ZERO,
                emit: Emit::Now(self.session_cancel(sm, envelope)),
            }],
            message_type::HEALTH_CHECK => vec![Scheduled {
                delay: Duration::ZERO,
                emit: Emit::Now(self.health_check(sm, envelope)),
            }],
            message_type::SETTINGS_APPLY => vec![Scheduled {
                delay: Duration::ZERO,
                emit: Emit::Now(self.settings_apply(sm, envelope)),
            }],
            other => {
                log::warn!("mock engine: unhandled outbound type {other}");
                Vec::new()
            }
        }
    }

    /// Fulfils an emission when its time came: the envelope to emit, or
    /// `None` when the engine moved on (a stale timer, an ended session).
    pub fn resolve(&mut self, emit: Emit, sm: &RuntimeStateMachine) -> Option<String> {
        match emit {
            Emit::Now(json) => Some(json),
            // `on_inbound` applies the ready and bumps the generation itself,
            // so the envelope names the generation the machine will have.
            Emit::EngineReady => {
                self.ready_pending = false;
                (sm.state() == RuntimeState::Starting).then(|| {
                    Envelope::new(
                        new_id(),
                        message_type::ENGINE_READY,
                        json!({
                            "engine": ENGINE_ID,
                            "engineVersion": ENGINE_VERSION,
                            "generation": sm.generation() + 1,
                            "display": { "targetFrameRate": 60, "screenRefreshRate": 60 },
                        }),
                    )
                    .to_json()
                })
            }
            Emit::Result { session } => {
                if sm.active_session_id() != Some(session.as_str()) {
                    return None;
                }
                // A normally completed session is ended too: a cancel that
                // arrives after its result is `not_active`, as the spec's
                // table says, not `unknown_session`.
                self.record_ended(&session);
                self.pending.remove(&session).map(|p| p.result)
            }
            Emit::SampleLogs { session } => (sm.active_session_id() == Some(session.as_str()))
                .then(|| self.sample_logs(&session)),
        }
    }

    fn session_start(
        &mut self,
        sm: &mut RuntimeStateMachine,
        envelope: &Envelope,
    ) -> Vec<Scheduled> {
        let session = envelope.id.clone();
        let mode = envelope.payload_str("mode").unwrap_or_default().to_owned();
        let mods = str_array(envelope.payload.get("mods"));
        if let Some(error) = self.validate_start(sm, envelope, &mode) {
            return vec![Scheduled {
                delay: Duration::ZERO,
                emit: Emit::Now(self.rejected(&session, &mode, &mods, error)),
            }];
        }
        let launch = &envelope.payload;
        sm.on_session_started(&session);
        let started = Envelope::new(
            &session,
            message_type::SESSION_STARTED,
            json!({ "sessionId": session, "mode": mode, "generation": sm.generation() }),
        )
        .to_json();
        self.pending.insert(
            session.clone(),
            Pending {
                mods: mods.clone(),
                result: self.default_result(&session, &mode, &mods, launch),
                mode: mode.clone(),
            },
        );
        vec![
            Scheduled {
                delay: Duration::ZERO,
                emit: Emit::Now(started),
            },
            Scheduled {
                delay: LOGS_DELAY,
                emit: Emit::SampleLogs {
                    session: session.clone(),
                },
            },
            Scheduled {
                delay: RESULT_DELAY,
                emit: Emit::Result { session },
            },
        ]
    }

    /// v2 § Rejected Start: every rule the spec makes the engine enforce.
    fn validate_start(
        &mut self,
        sm: &RuntimeStateMachine,
        envelope: &Envelope,
        mode: &str,
    ) -> Option<GameCoreError> {
        let payload = &envelope.payload;
        if sm.state() == RuntimeState::Busy {
            return Some(GameCoreError::new(
                "overlapping_session",
                "A session is already active.",
            ));
        }
        if !payload.get("level").is_some_and(Value::is_object)
            || !payload.get("options").is_some_and(Value::is_object)
        {
            return Some(GameCoreError::new(
                "invalid_payload",
                "session.start requires level and options objects",
            ));
        }
        match payload.get("mode").and_then(Value::as_str) {
            Some(m) if MODES.contains(&m) => {}
            Some(_) => {
                return Some(GameCoreError::new(
                    "unsupported_mode",
                    "Unknown session mode.",
                ));
            }
            None => {
                return Some(GameCoreError::new(
                    "invalid_payload",
                    "session.start.mode must be a string",
                ));
            }
        }
        if mode == "tier" && !payload.get("tier").is_some_and(Value::is_object) {
            return Some(GameCoreError::new(
                "invalid_payload",
                "mode = tier requires a tier payload",
            ));
        }
        let Some(options) = payload.get("options").and_then(Value::as_object) else {
            unreachable!()
        };
        if !options
            .get("recordPlayEvents")
            .is_some_and(Value::is_boolean)
        {
            return Some(GameCoreError::new(
                "invalid_payload",
                "options.recordPlayEvents must be a boolean",
            ));
        }
        match payload.get("mods") {
            Some(Value::Array(mods)) => {
                let unknown = mods
                    .iter()
                    .filter_map(Value::as_str)
                    .find(|m| !MODS.contains(m));
                if let Some(unknown) = unknown {
                    return Some(GameCoreError::new(
                        "invalid_mods",
                        format!("Unknown mod id `{unknown}`."),
                    ));
                }
                if !mods.iter().all(Value::is_string) {
                    return Some(GameCoreError::new("invalid_mods", "mods must be strings"));
                }
                let has = |m: &str| mods.iter().any(|v| v.as_str() == Some(m));
                let conflicting = (has("fast") && has("slow"))
                    || (has("flipAll") && (has("flipX") || has("flipY")));
                if conflicting {
                    return Some(GameCoreError::new("invalid_mods", "Conflicting mods."));
                }
            }
            Some(_) => return Some(GameCoreError::new("invalid_mods", "mods must be an array")),
            None => {
                return Some(GameCoreError::new(
                    "invalid_mods",
                    "session.start.mods is required",
                ));
            }
        }
        let settings = payload.get("settings");
        let missing: Vec<&str> = SETTINGS_GROUPS
            .iter()
            .copied()
            .filter(|g| {
                !settings
                    .and_then(|s| s.get(g))
                    .is_some_and(Value::is_object)
            })
            .collect();
        if !missing.is_empty() {
            return Some(GameCoreError::new(
                "invalid_settings",
                format!(
                    "session.start.settings requires every group; missing {}",
                    missing.join(", ")
                ),
            ));
        }
        let level = payload["level"].as_object()?;
        let meta = level.get("meta").filter(|m| m.is_object())?;
        let id_ok = meta
            .get("id")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty());
        let charts_ok = meta
            .get("charts")
            .and_then(Value::as_array)
            .is_some_and(|charts| {
                charts
                    .iter()
                    .any(|c| ["easy", "hard", "extreme"].contains(&chart_type(c)))
            });
        if !id_ok || !charts_ok {
            return Some(GameCoreError::new(
                "invalid_level_meta",
                "level.meta needs a non-empty id and a chart",
            ));
        }
        let selected = level.get("selectedDifficulty").and_then(Value::as_str);
        let known = meta
            .get("charts")
            .and_then(Value::as_array)
            .is_some_and(|charts| {
                charts
                    .iter()
                    .any(|c| selected.is_some() && chart_type(c) == selected.unwrap())
            });
        if !known {
            return Some(GameCoreError::new(
                "invalid_payload",
                "level.selectedDifficulty does not exist in level.meta.",
            ));
        }
        None
    }

    fn session_cancel(&mut self, sm: &mut RuntimeStateMachine, envelope: &Envelope) -> String {
        let session = envelope.id.as_str();
        let reason = envelope.payload_str("reason").unwrap_or("unknown");
        let active = sm.active_session_id() == Some(session);
        if active && self.cancelling.contains(session) {
            return engine_error_envelope(
                session,
                &GameCoreError::new(
                    "already_cancelling",
                    "A cancel for this session is already in progress.",
                ),
            );
        }
        if !active {
            let code = if self.ended.iter().any(|s| s == session) {
                "not_active"
            } else {
                "unknown_session"
            };
            return engine_error_envelope(
                session,
                &GameCoreError::new(code, "session.cancel does not match the active session."),
            );
        }
        self.cancelling.insert(session.to_owned());
        let (mode, mods) = self
            .pending
            .remove(session)
            .map(|p| (p.mode, p.mods))
            .unwrap_or_default();
        sm.on_session_ended();
        self.record_ended(session);
        let mut result = self.base_result(session, &mode, &mods);
        result["outcome"] = json!({ "kind": "cancelled", "reason": reason });
        // The cancelled result is the whole cancel: nothing is left in flight,
        // so a session started again under the same id cancels cleanly too.
        self.cancelling.remove(session);
        Envelope::new(session, message_type::SESSION_RESULT, result).to_json()
    }

    /// Remembers `session` as ended, keeping only the most recent
    /// [`ENDED_CAPACITY`] (a long-lived mock must not grow with its sessions).
    fn record_ended(&mut self, session: &str) {
        self.ended.push_back(session.to_owned());
        while self.ended.len() > ENDED_CAPACITY {
            self.ended.pop_front();
        }
    }

    fn health_check(&mut self, sm: &RuntimeStateMachine, envelope: &Envelope) -> String {
        // `health.ok.state` has no `unavailable`: with no engine there is
        // nothing to answer, and the spec routes that to `engine.error`.
        if sm.state() == RuntimeState::Unavailable {
            return engine_error_envelope(
                &envelope.id,
                &GameCoreError::runtime_unavailable("The mock engine has not been started."),
            );
        }
        let mut payload = json!({ "engine": ENGINE_ID, "generation": sm.generation(), "state": sm.state().wire_name() });
        if let Some(active) = sm.active_session_id() {
            payload["activeSessionId"] = Value::from(active);
        }
        Envelope::new(&envelope.id, message_type::HEALTH_OK, payload).to_json()
    }

    /// v2 § Settings Completeness: a partial update; every ignored or invalid
    /// field is visible, and during play only realtime-safe fields apply.
    fn settings_apply(&mut self, sm: &RuntimeStateMachine, envelope: &Envelope) -> String {
        let (mut applied, mut deferred, mut rejected): (Vec<Value>, Vec<Value>, Vec<Value>) =
            Default::default();
        let busy = sm.is_busy();
        for (group, fields) in &envelope.payload {
            if !SETTINGS_GROUPS.contains(&group.as_str()) {
                rejected.push(Value::from(group.as_str()));
                continue;
            }
            let Value::Object(fields) = fields else {
                rejected.push(Value::from(group.as_str()));
                continue;
            };
            for field in fields.keys() {
                let path = format!("{group}.{field}");
                if !known_setting(group, field) {
                    rejected.push(Value::from(path));
                } else if busy && !realtime_safe(group, field) {
                    deferred.push(Value::from(path));
                } else {
                    applied.push(Value::from(path));
                }
            }
        }
        let applied_ok = rejected.is_empty();
        Envelope::new(
            &envelope.id,
            message_type::SETTINGS_APPLIED,
            json!({
                "applied": applied_ok,
                "appliedFields": applied,
                "deferredFields": deferred,
                "rejectedFields": rejected,
                "errors": [],
            }),
        )
        .to_json()
    }

    fn rejected(
        &mut self,
        session: &str,
        mode: &str,
        mods: &[String],
        error: GameCoreError,
    ) -> String {
        self.record_ended(session);
        let mut result = self.base_result(session, mode, mods);
        result["outcome"] = json!({ "kind": "rejected" });
        result["error"] = error.to_value();
        Envelope::new(session, message_type::SESSION_RESULT, result).to_json()
    }

    fn base_result(&self, session: &str, mode: &str, mods: &[String]) -> Value {
        json!({
            "sessionId": session,
            "mode": if mode.is_empty() { "ranked" } else { mode },
            "mods": mods,
            "flags": { "usedAutoMod": mods.iter().any(|m| AUTO_CLASS_MODS.contains(&m.as_str())) },
            // The mock records no play events and emits no session.telemetry.
            "telemetry": { "available": false, "eventsRecorded": 0, "bytes": 0 },
            "timestamp": now_ms(),
        })
    }

    fn default_result(
        &self,
        session: &str,
        mode: &str,
        mods: &[String],
        launch: &Map<String, Value>,
    ) -> String {
        let mut payload = self.base_result(session, mode, mods);
        payload["outcome"] = json!({ "kind": if matches!(mode, "calibration" | "globalCalibration") { "calibration" } else { "completed" } });
        match mode {
            "calibration" | "globalCalibration" => {
                payload["calibration"] = json!({ "baseNoteOffset": 0.0, "levelNoteOffset": 0.0 });
            }
            "ranked" | "practice" | "tier" => {
                payload["level"] = level_result(launch);
                payload["score"] = score_result();
                if mode == "tier"
                    && let Some(tier) = launch.get("tier").and_then(Value::as_object)
                {
                    payload["tier"] = tier_result(tier);
                }
            }
            _ => {}
        }
        Envelope::new(session, message_type::SESSION_RESULT, payload).to_json()
    }

    fn sample_logs(&mut self, session: &str) -> String {
        let samples = [
            ("debug", "Mock runtime accepted session", None),
            ("warning", "Mock Unity: storyboard texture cache miss", None),
            (
                "error",
                "Mock Unity: Unity artifact not mounted",
                Some("MockGameCoreBridge::session_start"),
            ),
        ];
        let logs: Vec<Value> = samples
            .into_iter()
            .map(|(level, message, stack_trace)| {
                let mut entry = json!({ "level": level, "message": message, "timestamp": now_ms(), "sessionId": session });
                if let Some(stack_trace) = stack_trace {
                    entry["stackTrace"] = Value::from(stack_trace);
                }
                entry
            })
            .collect();
        Envelope::new(
            new_id(),
            message_type::LOGS_BATCH,
            json!({
                "reason": "trigger",
                "triggerLevel": "error",
                "timestamp": now_ms(),
                "truncated": false,
                "logs": logs,
            }),
        )
        .to_json()
    }
}

fn chart_type(chart: &Value) -> &str {
    chart
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn str_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn level_result(launch: &Map<String, Value>) -> Value {
    let level = launch.get("level").and_then(Value::as_object);
    let meta = level.and_then(|l| l.get("meta")).and_then(Value::as_object);
    let selected = level
        .and_then(|l| l.get("selectedDifficulty"))
        .and_then(Value::as_str)
        .unwrap_or("hard");
    let chart = meta
        .and_then(|m| m.get("charts"))
        .and_then(Value::as_array)
        .and_then(|charts| charts.iter().find(|c| chart_type(c) == selected));
    json!({
        "id": meta.and_then(|m| m.get("id")).and_then(Value::as_str).unwrap_or("mock-level"),
        "title": meta.and_then(|m| m.get("title")).and_then(Value::as_str).unwrap_or("Mock Level"),
        "difficulty": selected,
        "difficultyLevel": chart.and_then(|c| c.get("difficulty")).and_then(Value::as_i64).unwrap_or(1),
    })
}

fn score_result() -> Value {
    json!({
        "score": 950000,
        "accuracy": 0.97,
        "maxCombo": 50,
        "gradeCounts": { "perfect": 900, "great": 80, "good": 15, "bad": 3, "miss": 2 },
        "early": 4,
        "late": 6,
        "averageTimingError": 0.0,
        "standardTimingError": 12.5,
    })
}

fn tier_result(tier: &Map<String, Value>) -> Value {
    let max_health = tier
        .get("maxHealth")
        .and_then(Value::as_f64)
        .unwrap_or(1000.0);
    let health = tier
        .get("health")
        .or_else(|| tier.get("initialHealth"))
        .and_then(Value::as_f64)
        .unwrap_or(max_health);
    let combo = tier
        .get("combo")
        .or_else(|| tier.get("initialCombo"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    json!({
        "tierId": tier.get("tierId").and_then(Value::as_str).unwrap_or("mock-tier"),
        "stageIndex": tier.get("stageIndex").and_then(Value::as_i64).unwrap_or(0),
        "stageCount": tier.get("stageCount").and_then(Value::as_i64).unwrap_or(1),
        "health": (health * 0.85).max(0.0),
        "maxHealth": max_health,
        "combo": combo + 50,
    })
}

fn known_setting(group: &str, field: &str) -> bool {
    const PROFILE: [&str; 7] = [
        "language",
        "baseNoteOffset",
        "levelNoteOffset",
        "headsetNoteOffset",
        "judgmentOffset",
        "hitTapticFeedback",
        "menuTapticFeedback",
    ];
    const RUNTIME: [&str; 2] = ["musicVolume", "soundEffectsVolume"];
    const VISUAL: [&str; 16] = [
        "noteSize",
        "horizontalMargin",
        "verticalMargin",
        "restrictPlayAreaAspectRatio",
        "coverOpacity",
        "displayStoryboardEffects",
        "displayBoundaries",
        "skipMusicOnCompletion",
        "displayEarlyLateIndicators",
        "displayNoteIds",
        "useExperimentalNoteAr",
        "useExperimentalNoteAnimations",
        "clearEffectsSize",
        "displayProfiler",
        "adaptOverlayToSafeArea",
        "graphicsQuality",
    ];
    const AUDIO: [&str; 4] = [
        "hitSound",
        "holdHitSoundTiming",
        "useNativeAudio",
        "androidDspBufferSize",
    ];
    const NOTE_STYLE: [&str; 5] = [
        "hitboxSizes",
        "ringColors",
        "fillColors",
        "fillColorsAlt",
        "useFillColorForDragChildNodes",
    ];
    let known: &[&str] = match group {
        "profile" => &PROFILE,
        "runtime" => &RUNTIME,
        "visual" => &VISUAL,
        "audio" => &AUDIO,
        "noteStyle" => &NOTE_STYLE,
        _ => &[],
    };
    known.contains(&field)
}

/// v2 § Settings Realtime Safety.
fn realtime_safe(group: &str, field: &str) -> bool {
    matches!(
        (group, field),
        ("runtime", "musicVolume") | ("runtime", "soundEffectsVolume")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn started() -> (MockGameCoreBridge, RuntimeStateMachine) {
        let mut mock = MockGameCoreBridge::new();
        let mut sm = RuntimeStateMachine::new();
        for s in mock.ensure_runtime_started(&mut sm) {
            if let Some(json) = mock.resolve(s.emit, &sm) {
                let env = Envelope::parse(&json).unwrap();
                assert_eq!(env.kind, "engine.ready");
                sm.on_engine_ready();
            }
        }
        assert_eq!(sm.state(), RuntimeState::Ready);
        (mock, sm)
    }

    fn launch(mode: &str) -> Envelope {
        Envelope::new(
            "s1",
            message_type::SESSION_START,
            json!({
                "mode": mode,
                "level": {
                    "meta": { "schema_version": 1, "version": 1, "id": "example.level", "title": "Example", "artist": "A",
                              "music": { "path": "music.ogg" },
                              "charts": [{ "type": "hard", "difficulty": 14, "path": "charts/hard.json" }] },
                    "selectedDifficulty": "hard",
                    "assets": { "vfsUri": "file:///tmp/level/", "chartPath": "charts/hard.json", "musicPath": "music.ogg" }
                },
                "mods": ["fast"],
                "settings": { "profile": {}, "runtime": {}, "visual": {}, "audio": {}, "noteStyle": {} },
                "options": { "recordPlayEvents": true },
                "tier": { "tierId": "t", "stageIndex": 0, "stageCount": 3, "maxHealth": 100, "initialHealth": 100, "initialCombo": 0 }
            }),
        )
    }

    fn emit_all(
        mock: &mut MockGameCoreBridge,
        sm: &mut RuntimeStateMachine,
        list: Vec<Scheduled>,
    ) -> Vec<Envelope> {
        let mut out = Vec::new();
        for scheduled in list {
            if let Some(json) = mock.resolve(scheduled.emit, sm) {
                let env = Envelope::parse(&json).unwrap();
                apply_inbound(sm, &env);
                out.push(env);
            }
        }
        out
    }

    /// What the bridge's `on_inbound` does to the state machine for these kinds.
    fn apply_inbound(sm: &mut RuntimeStateMachine, env: &Envelope) {
        match env.kind.as_str() {
            message_type::ENGINE_READY => sm.on_engine_ready(),
            message_type::SESSION_STARTED => sm.on_session_started(&env.id),
            message_type::SESSION_RESULT => sm.on_session_ended(),
            _ => {}
        }
    }

    #[test]
    fn ready_comes_once_with_a_new_generation() {
        let mut mock = MockGameCoreBridge::new();
        let mut sm = RuntimeStateMachine::new();
        let first = mock.ensure_runtime_started(&mut sm);
        assert_eq!(
            first,
            vec![Scheduled {
                delay: READY_DELAY,
                emit: Emit::EngineReady
            }]
        );
        assert!(
            mock.ensure_runtime_started(&mut sm).is_empty(),
            "no second timer while starting"
        );
        let ready = emit_all(&mut mock, &mut sm, first).remove(0);
        assert_eq!(ready.kind, "engine.ready");
        assert_eq!(ready.payload["engine"], "mock");
        assert_eq!(ready.payload["generation"], 1);
        assert_eq!(sm.state(), RuntimeState::Ready);
        assert!(
            mock.ensure_runtime_started(&mut sm).is_empty(),
            "ready is resident"
        );
        assert_eq!(
            mock.resolve(Emit::EngineReady, &sm),
            None,
            "a stale ready timer emits nothing"
        );
    }

    #[test]
    fn surface_hides_and_resumes() {
        let (mut mock, mut sm) = started();
        mock.hide_game_surface(&mut sm);
        assert_eq!(sm.state(), RuntimeState::Suspended);
        assert!(mock.show_game_surface(&mut sm).is_empty());
        assert_eq!(sm.state(), RuntimeState::Ready);
    }

    #[test]
    fn a_session_runs_started_logs_result_in_order() {
        let (mut mock, mut sm) = started();
        let schedule = mock.on_outbound(&mut sm, &launch("ranked"));
        assert_eq!(sm.state(), RuntimeState::Busy);
        assert_eq!(sm.active_session_id(), Some("s1"));
        let kinds: Vec<_> = schedule
            .iter()
            .map(|s| (s.delay, std::mem::discriminant(&s.emit)))
            .collect();
        assert_eq!(
            kinds,
            [
                (
                    Duration::ZERO,
                    std::mem::discriminant(&Emit::Now(String::new()))
                ),
                (
                    LOGS_DELAY,
                    std::mem::discriminant(&Emit::SampleLogs {
                        session: String::new()
                    })
                ),
                (
                    RESULT_DELAY,
                    std::mem::discriminant(&Emit::Result {
                        session: String::new()
                    })
                ),
            ]
        );
        let immediate = emit_all(&mut mock, &mut sm, schedule[..1].to_vec()).remove(0);
        assert_eq!(immediate.kind, "session.started");
        assert_eq!(immediate.payload["generation"], 1);
        let logs = mock
            .resolve(
                Emit::SampleLogs {
                    session: "s1".into(),
                },
                &sm,
            )
            .unwrap();
        let logs = Envelope::parse(&logs).unwrap();
        assert_eq!(logs.kind, "logs.batch");
        assert_eq!(logs.payload["logs"][2]["level"], "error");
        let result = mock
            .resolve(
                Emit::Result {
                    session: "s1".into(),
                },
                &sm,
            )
            .unwrap();
        let result = Envelope::parse(&result).unwrap();
        assert_eq!(result.kind, "session.result");
        assert_eq!(result.payload["outcome"], json!({"kind": "completed"}));
        assert_eq!(result.payload["level"]["difficulty"], "hard");
        assert_eq!(result.payload["score"]["score"], 950000);
        assert_eq!(result.payload["telemetry"]["available"], false);
        assert_eq!(result.payload["mods"], json!(["fast"]));
        assert_eq!(result.payload["flags"], json!({"usedAutoMod": false}));
        assert!(
            result.payload.get("tier").is_none() && result.payload.get("calibration").is_none()
        );
        sm.on_session_ended();
        assert_eq!(sm.state(), RuntimeState::Ready);
        assert_eq!(
            mock.resolve(
                Emit::Result {
                    session: "s1".into()
                },
                &sm
            ),
            None,
            "one terminal result"
        );
    }

    #[test]
    fn modes_shape_the_result() {
        let (mut mock, mut sm) = started();
        for (mode, has) in [("tier", "tier"), ("calibration", "calibration")] {
            mock.on_outbound(&mut sm, &launch(mode));
            let json = mock
                .resolve(
                    Emit::Result {
                        session: "s1".into(),
                    },
                    &sm,
                )
                .unwrap();
            let result = Envelope::parse(&json).unwrap();
            assert!(result.payload.get(has).is_some(), "{mode}");
            assert_eq!(
                result.payload["outcome"]["kind"],
                if mode == "calibration" {
                    "calibration"
                } else {
                    "completed"
                }
            );
            if mode == "tier" {
                assert_eq!(result.payload["tier"]["maxHealth"], 100.0);
                assert_eq!(result.payload["tier"]["combo"], 50);
            }
            sm.on_session_ended();
        }
        let auto =
            Envelope::parse(&launch("ranked").to_json().replace("\"fast\"", "\"auto\"")).unwrap();
        mock.on_outbound(&mut sm, &auto);
        let json = mock
            .resolve(
                Emit::Result {
                    session: "s1".into(),
                },
                &sm,
            )
            .unwrap();
        assert_eq!(
            Envelope::parse(&json).unwrap().payload["flags"],
            json!({"usedAutoMod": true})
        );
    }

    #[test]
    fn rejects_bad_starts_with_structured_errors() {
        let (mut mock, mut sm) = started();
        let cases: Vec<(&str, Value, &str)> = vec![
            (
                "unknown mode",
                json!({"mode": "standard"}),
                "unsupported_mode",
            ),
            (
                "no tier",
                json!({"mode": "tier", "tier": null}),
                "invalid_payload",
            ),
            ("unknown mod", json!({"mods": ["speedy"]}), "invalid_mods"),
            (
                "conflicting mods",
                json!({"mods": ["fast", "slow"]}),
                "invalid_mods",
            ),
            (
                "flip conflict",
                json!({"mods": ["flipAll", "flipX"]}),
                "invalid_mods",
            ),
            (
                "sparse settings",
                json!({"settings": {"profile": {}, "runtime": {}, "visual": {}, "audio": {}}}),
                "invalid_settings",
            ),
            (
                "bad difficulty",
                json!({"level": {"meta": {"id": "l", "charts": [{"type": "hard"}]}, "selectedDifficulty": "extreme"}}),
                "invalid_payload",
            ),
            (
                "no charts",
                json!({"level": {"meta": {"id": "l", "charts": [{"type": "hard"}]}, "selectedDifficulty": "easy"}}),
                "invalid_payload",
            ),
            (
                "empty id",
                json!({"level": {"meta": {"id": ""}, "selectedDifficulty": "hard"}}),
                "invalid_level_meta",
            ),
            ("no options", json!({"options": null}), "invalid_payload"),
        ];
        for (name, patch, code) in cases {
            let mut payload = launch("ranked").payload.clone();
            merge(&mut payload, patch.as_object().unwrap());
            let env = Envelope {
                payload,
                ..launch("ranked")
            };
            let out = mock.on_outbound(&mut sm, &env);
            assert_eq!(out.len(), 1, "{name}");
            let result = Envelope::parse(&mock.resolve(out[0].emit.clone(), &sm).unwrap()).unwrap();
            assert_eq!(result.kind, "session.result", "{name}");
            assert_eq!(
                result.payload["outcome"],
                json!({"kind": "rejected"}),
                "{name}"
            );
            assert_eq!(result.payload["error"]["code"], code, "{name}");
            assert_eq!(result.id, "s1", "{name}");
            assert_eq!(sm.state(), RuntimeState::Ready, "{name} leaves no session");
        }
        sm.on_session_started("x");
        let out = mock.on_outbound(&mut sm, &launch("ranked"));
        let result = Envelope::parse(&mock.resolve(out[0].emit.clone(), &sm).unwrap()).unwrap();
        assert_eq!(result.payload["error"]["code"], "overlapping_session");
    }

    fn merge(target: &mut Map<String, Value>, patch: &Map<String, Value>) {
        for (k, v) in patch {
            target.insert(k.clone(), v.clone());
        }
    }

    #[test]
    fn cancel_edges_follow_the_spec_table() {
        let (mut mock, mut sm) = started();
        let unknown = mock
            .on_outbound(&mut sm, &cancel("nope", "userBack"))
            .remove(0);
        assert_eq!(
            Envelope::parse(&mock.resolve(unknown.emit, &sm).unwrap())
                .unwrap()
                .payload["error"]["code"],
            "unknown_session"
        );
        mock.on_outbound(&mut sm, &launch("ranked"));
        let out = mock
            .on_outbound(&mut sm, &cancel("s1", "userBack"))
            .remove(0);
        let json = mock.resolve(out.emit, &sm).unwrap();
        let result = Envelope::parse(&json).unwrap();
        assert_eq!(result.kind, "session.result");
        assert_eq!(
            result.payload["outcome"],
            json!({"kind": "cancelled", "reason": "userBack"})
        );
        assert_eq!(sm.state(), RuntimeState::Ready);
        assert_eq!(
            mock.resolve(
                Emit::Result {
                    session: "s1".into()
                },
                &sm
            ),
            None,
            "the scheduled result is dropped"
        );
        let again = mock
            .on_outbound(&mut sm, &cancel("s1", "userBack"))
            .remove(0);
        assert_eq!(
            Envelope::parse(&mock.resolve(again.emit, &sm).unwrap())
                .unwrap()
                .payload["error"]["code"],
            "not_active"
        );
    }

    fn cancel(id: &str, reason: &str) -> Envelope {
        Envelope::new(
            id,
            message_type::SESSION_CANCEL,
            json!({ "reason": reason }),
        )
    }

    fn cancel_code(
        mock: &mut MockGameCoreBridge,
        sm: &mut RuntimeStateMachine,
        id: &str,
    ) -> String {
        let out = mock.on_outbound(sm, &cancel(id, "userBack")).remove(0);
        let env = Envelope::parse(&mock.resolve(out.emit, sm).unwrap()).unwrap();
        assert_eq!(env.kind, "engine.error", "{id}");
        env.payload["error"]["code"].as_str().unwrap().to_owned()
    }

    fn launch_as(id: &str) -> Envelope {
        Envelope {
            id: id.to_owned(),
            ..launch("ranked")
        }
    }

    #[test]
    fn completed_sessions_cancel_not_active_and_the_bookkeeping_stays_bounded() {
        let (mut mock, mut sm) = started();
        // A normally completed session: its result resolves, and a cancel that
        // comes after it is `not_active` (it used to be `unknown_session`).
        mock.on_outbound(&mut sm, &launch("ranked"));
        let result = mock
            .resolve(
                Emit::Result {
                    session: "s1".into(),
                },
                &sm,
            )
            .unwrap();
        assert_eq!(
            Envelope::parse(&result).unwrap().payload["outcome"]["kind"],
            "completed"
        );
        sm.on_session_ended();
        assert_eq!(
            cancel_code(&mut mock, &mut sm, "s1"),
            "not_active",
            "a finished session is remembered as ended"
        );
        assert!(mock.cancelling.is_empty());

        // The same id, started again and cancelled: a real cancel. (With the
        // cancel set never cleaned, this was `already_cancelling`.)
        mock.on_outbound(&mut sm, &launch("ranked"));
        let out = mock
            .on_outbound(&mut sm, &cancel("s1", "userBack"))
            .remove(0);
        let env = Envelope::parse(&mock.resolve(out.emit, &sm).unwrap()).unwrap();
        assert_eq!(env.kind, "session.result");
        assert_eq!(env.payload["outcome"]["kind"], "cancelled");
        assert!(
            mock.cancelling.is_empty(),
            "a completed cancel leaves nothing in flight"
        );

        // A long-lived engine: both records stay bounded, the oldest evicted.
        for i in 0..100 {
            let id = format!("c{i}");
            mock.on_outbound(&mut sm, &launch_as(&id));
            let out = mock
                .on_outbound(&mut sm, &cancel(&id, "userBack"))
                .remove(0);
            let env = Envelope::parse(&mock.resolve(out.emit, &sm).unwrap()).unwrap();
            assert_eq!(env.kind, "session.result", "{id}");
        }
        assert!(mock.cancelling.is_empty());
        assert!(mock.ended.len() <= ENDED_CAPACITY);
        assert_eq!(
            cancel_code(&mut mock, &mut sm, "c99"),
            "not_active",
            "the most recent are remembered"
        );
        assert_eq!(
            cancel_code(&mut mock, &mut sm, "c0"),
            "unknown_session",
            "the oldest are forgotten"
        );
        assert_eq!(sm.state(), RuntimeState::Ready);
    }

    #[test]
    fn health_answers_with_the_state_and_session() {
        let mut mock = MockGameCoreBridge::new();
        let mut sm = RuntimeStateMachine::new();
        let check = Envelope::new("h0", message_type::HEALTH_CHECK, json!({}));
        let down = mock.on_outbound(&mut sm, &check).remove(0);
        let err = Envelope::parse(&mock.resolve(down.emit, &sm).unwrap()).unwrap();
        assert_eq!(err.kind, "engine.error");
        assert_eq!(err.payload["error"]["code"], "runtime_unavailable");
        let (mut mock, mut sm) = started();
        mock.on_outbound(&mut sm, &launch("ranked"));
        let out = mock.on_outbound(&mut sm, &check).remove(0);
        let ok = Envelope::parse(&mock.resolve(out.emit, &sm).unwrap()).unwrap();
        assert_eq!(ok.id, "h0");
        assert_eq!(ok.kind, "health.ok");
        assert_eq!(
            Value::Object(ok.payload),
            json!({"engine": "mock", "generation": 1, "state": "busy", "activeSessionId": "s1"})
        );
    }

    #[test]
    fn settings_apply_reports_every_field() {
        let mut mock = MockGameCoreBridge::new();
        let apply = Envelope::new(
            "set",
            message_type::SETTINGS_APPLY,
            json!({ "profile": { "language": "zh-CN" }, "runtime": { "musicVolume": 0.8 }, "visual": { "displayProfiler": true }, "bogus": { "x": 1 } }),
        );
        let out = mock
            .on_outbound(&mut RuntimeStateMachine::new(), &apply)
            .remove(0);
        let applied =
            Envelope::parse(&mock.resolve(out.emit, &RuntimeStateMachine::new()).unwrap()).unwrap();
        assert_eq!(applied.payload["applied"], false);
        assert_eq!(
            applied.payload["appliedFields"],
            json!([
                "profile.language",
                "runtime.musicVolume",
                "visual.displayProfiler"
            ])
        );
        assert_eq!(applied.payload["rejectedFields"], json!(["bogus"]));
        assert_eq!(applied.payload["deferredFields"], json!([]));
        let (mut mock, mut sm) = started();
        assert!(
            mock.on_outbound(&mut sm, &Envelope::new("x", "bridge.status", json!({})))
                .is_empty(),
            "v1 types are ignored"
        );
        let (mut mock_busy, mut sm_busy) = started();
        mock_busy.on_outbound(&mut sm_busy, &launch("ranked"));
        let during_play = Envelope::new(
            "set2",
            message_type::SETTINGS_APPLY,
            json!({ "runtime": { "musicVolume": 0.5 }, "visual": { "displayProfiler": true } }),
        );
        let out = mock_busy.on_outbound(&mut sm_busy, &during_play).remove(0);
        let applied = Envelope::parse(&mock_busy.resolve(out.emit, &sm_busy).unwrap()).unwrap();
        assert_eq!(applied.kind, "settings.applied");
        assert_eq!(
            applied.payload["appliedFields"],
            json!(["runtime.musicVolume"])
        );
        assert_eq!(
            applied.payload["deferredFields"],
            json!(["visual.displayProfiler"])
        );
        assert_eq!(applied.payload["applied"], true);
    }
}
