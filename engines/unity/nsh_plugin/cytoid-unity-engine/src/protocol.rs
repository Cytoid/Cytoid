//! The v2 wire envelope (`docs/host-protocol-v2.md`): the schema marker, the
//! envelope shape and the small helpers every producer shares (the mock
//! engine, the failure synthesizer, the bridge).

use std::{
    collections::hash_map::RandomState,
    hash::{BuildHasher, Hasher},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The exact schema marker of every v2 envelope. A fail-fast marker, not a
/// version negotiation field: receivers drop anything else.
pub const SCHEMA: &str = "cytoid.game-core.v2";

/// The message types the bridge itself acts on (it forwards all others as
/// they are).
pub mod message_type {
    /// Engine → host: the engine initialized and accepts a session.
    pub const ENGINE_READY: &str = "engine.ready";
    /// Engine → host: a non-session runtime error.
    pub const ENGINE_ERROR: &str = "engine.error";
    /// Host → engine: one liveness check.
    pub const HEALTH_CHECK: &str = "health.check";
    /// Engine → host: the answer to [`HEALTH_CHECK`].
    pub const HEALTH_OK: &str = "health.ok";
    /// Host → engine: a partial settings update outside a launch.
    pub const SETTINGS_APPLY: &str = "settings.apply";
    /// Engine → host: the structured acknowledgement of [`SETTINGS_APPLY`].
    pub const SETTINGS_APPLIED: &str = "settings.applied";
    /// Host → engine: start exactly one gameplay session; the id is the session id.
    pub const SESSION_START: &str = "session.start";
    /// Engine → host: `session.start` was accepted and play is beginning.
    pub const SESSION_STARTED: &str = "session.started";
    /// Host → engine: cancel the active session.
    pub const SESSION_CANCEL: &str = "session.cancel";
    /// Engine → host: optional telemetry, strictly before the result.
    #[allow(dead_code)] // the mock records nothing; the bridge forwards it as it is
    pub const SESSION_TELEMETRY: &str = "session.telemetry";
    /// Engine → host: the terminal gameplay outcome.
    pub const SESSION_RESULT: &str = "session.result";
    /// Engine → host (synthesized by the native bridge): a session killed by a runtime failure.
    pub const SESSION_FAILED: &str = "session.failed";
    /// Engine → host: buffered engine logs.
    pub const LOGS_BATCH: &str = "logs.batch";
}

/// A decoded envelope. `payload` is kept as a JSON object: the bridge reads
/// the few fields it acts on and forwards the rest untouched.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Envelope {
    /// Always [`SCHEMA`].
    pub schema: String,
    /// The correlation id; for a session, also the session id.
    pub id: String,
    /// The message type.
    #[serde(rename = "type")]
    pub kind: String,
    /// The type-specific payload (`{}` when empty).
    pub payload: Map<String, Value>,
}

impl Envelope {
    /// An envelope of `kind` with `payload`.
    pub fn new(id: impl Into<String>, kind: &str, payload: Value) -> Self {
        Self {
            schema: SCHEMA.to_owned(),
            id: id.into(),
            kind: kind.to_owned(),
            payload: payload.as_object().cloned().unwrap_or_default(),
        }
    }

    /// Decodes `json`, demanding the shape the spec makes fail-fast: the
    /// exact [`SCHEMA`], a string `id`, a string `type` and an object
    /// `payload`. `None` for anything else.
    pub fn parse(json: &str) -> Option<Self> {
        let envelope: Self = serde_json::from_str(json).ok()?;
        (envelope.schema == SCHEMA && !envelope.kind.is_empty()).then_some(envelope)
    }

    /// The envelope as a JSON string for the wire.
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("an envelope serializes")
    }

    /// `payload[key]` as a string, if it is one.
    pub fn payload_str(&self, key: &str) -> Option<&str> {
        self.payload.get(key).and_then(Value::as_str)
    }
}

/// Unix epoch milliseconds, the wire's timestamp unit.
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|since| since.as_millis() as u64)
        .unwrap_or(0)
}

/// A random-looking RFC 4122-shaped version 4 id, for envelope correlation
/// ids the bridge and the mock produce (`engine.ready`, `logs.batch`). Not a
/// security primitive: the entropy is `RandomState`'s seeding and the clock.
pub fn new_id() -> String {
    nsh_core::pooled_thread_local! {
        static STATE: std::cell::Cell<u64> = std::cell::Cell::new(seed());
    }
    fn seed() -> u64 {
        let mut h = RandomState::new().build_hasher();
        let stack = 0u8;
        h.write_u64(now_ms());
        h.write_u64(&stack as *const u8 as u64);
        h.finish()
    }
    fn next() -> u64 {
        STATE.with(|s| {
            // xorshift64*; any non-zero seed has period 2^64 - 1.
            let mut x = s.get() | 1;
            x ^= x >> 12;
            x ^= x << 25;
            x ^= x >> 27;
            s.set(x);
            x.wrapping_mul(0x2545_F491_4F6C_DD1D)
        })
    }
    let (a, b) = (next(), next());
    let time_low = a as u32;
    let time_mid = (a >> 32) as u16;
    let time_hi = ((a >> 48) as u16 & 0x0fff) | 0x4000;
    let variant = (b as u16 & 0x3fff) | 0x8000;
    let node = (b >> 16) & 0xffff_ffff_ffff;
    format!("{time_low:08x}-{time_mid:04x}-{time_hi:04x}-{variant:04x}-{node:012x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn envelope_round_trips_and_keeps_the_schema_marker() {
        let json = format!(
            r#"{{"schema":"{SCHEMA}","id":"s1","type":"session.start","payload":{{"mode":"ranked"}}}}"#
        );
        let envelope = Envelope::parse(&json).expect("decodes");
        assert_eq!(envelope.kind, "session.start");
        assert_eq!(envelope.payload_str("mode"), Some("ranked"));
        assert_eq!(Envelope::parse(&envelope.to_json()), Some(envelope));
        assert_eq!(
            Envelope::new(
                "s1",
                message_type::SESSION_START,
                serde_json::json!({"mode": "practice"})
            ),
            Envelope {
                schema: SCHEMA.to_owned(),
                id: "s1".to_owned(),
                kind: "session.start".to_owned(),
                payload: serde_json::json!({"mode": "practice"})
                    .as_object()
                    .unwrap()
                    .clone()
            }
        );
    }

    #[test]
    fn envelope_rejects_what_the_spec_makes_fail_fast() {
        for bad in [
            r#"{"schema":"cytoid.game-core.v1","id":"x","type":"engine.ready","payload":{}}"#,
            r#"{"schema":"cytoid.game-core.v2","id":7,"type":"engine.ready","payload":{}}"#,
            r#"{"schema":"cytoid.game-core.v2","id":"x","type":"engine.ready","payload":[]}"#,
            r#"{"schema":"cytoid.game-core.v2","id":"x","payload":{}}"#,
            r#"{"schema":"cytoid.game-core.v2","id":"x","type":"","payload":{}}"#,
            "not json",
            "[]",
        ] {
            assert!(Envelope::parse(bad).is_none(), "accepted {bad}");
        }
        assert!(serde_json::to_string(&Envelope::new("x", "t", Value::Null)).is_ok());
    }

    #[test]
    fn ids_are_v4_shaped_and_unique() {
        let a = new_id();
        let b = new_id();
        assert_ne!(a, b);
        for id in [&a, &b] {
            assert_eq!(id.len(), 36, "{id}");
            assert_eq!(&id[14..15], "4", "{id}");
            assert_eq!(id.chars().filter(|c| *c == '-').count(), 4, "{id}");
        }
    }
}
