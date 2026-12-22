//! Runtime failures the engine cannot report itself (v2 § Active-Session
//! Runtime Failure): the T4/T5/T6 trigger kinds, the structured error every
//! error-carrying payload shares, and the two envelopes the native bridge
//! synthesizes — `session.failed` for an active session, `engine.error` for
//! everything else, never both.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::protocol::{self, Envelope, message_type};

/// Why the bridge ends an active session on the runtime's behalf. Each maps
/// to one `runtime_*` error code; the literals are the wire contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RuntimeFailureTrigger {
    /// The engine generation incremented while a session was active: the
    /// new engine instance does not know about the old session.
    GenerationChange,
    /// The native bridge cannot deliver messages to the engine process.
    Unreachable,
    /// The engine surface was destroyed during active play (Android
    /// Activity destroyed, iOS Unity window unloaded).
    #[cfg_attr(
        not(any(target_os = "android", target_os = "ios", test)),
        allow(dead_code)
    )]
    SurfaceLost,
}

impl RuntimeFailureTrigger {
    /// The v2 `error.code` of this trigger.
    pub fn error_code(self) -> &'static str {
        match self {
            Self::GenerationChange => "runtime_recreated",
            Self::Unreachable => "runtime_unreachable",
            Self::SurfaceLost => "runtime_surface_lost",
        }
    }

    /// The default human-readable message of this trigger.
    pub fn default_message(self) -> &'static str {
        match self {
            Self::GenerationChange => {
                "Runtime recreated: engine generation incremented while a session was active."
            }
            Self::Unreachable => {
                "Runtime unreachable: native bridge cannot deliver messages to the engine."
            }
            Self::SurfaceLost => {
                "Runtime surface lost: engine surface was destroyed during active play."
            }
        }
    }

    /// The error this trigger carries.
    pub fn error(self) -> GameCoreError {
        GameCoreError::new(self.error_code(), self.default_message())
    }
}

/// The structured error shape of `engine.error`, `session.failed` and the
/// runtime snapshot's `error` (v2 § ErrorPayload).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GameCoreError {
    /// Stable machine-readable code.
    pub code: String,
    /// Human-readable diagnostic, in English.
    pub message: String,
    /// Structured debug details, when there are any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<Map<String, Value>>,
}

impl GameCoreError {
    /// An error without details.
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            details: None,
        }
    }

    /// `runtime_unavailable`: no engine artifact or runtime.
    pub fn runtime_unavailable(message: impl Into<String>) -> Self {
        Self::new("runtime_unavailable", message)
    }

    /// `runtime_exception`: an unhandled exception outside any session.
    pub fn runtime_exception(message: impl Into<String>) -> Self {
        Self::new("runtime_exception", message)
    }

    /// This error with `details`.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn with_details(mut self, details: Map<String, Value>) -> Self {
        self.details = Some(details);
        self
    }

    /// The wire object: `code`, `message`, and `details` only when present.
    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).expect("an error serializes")
    }

    /// Decodes a wire object. `code` and `message` must be strings, and a
    /// present `details` must be an object (a malformed one is rejected
    /// rather than dropped, as the spec defines `details` as an object).
    pub fn from_value(value: &Value) -> Option<Self> {
        if value.get("details").is_some_and(|d| !d.is_object()) {
            return None;
        }
        serde_json::from_value(value.clone()).ok()
    }
}

/// The `session.failed` envelope the native bridge synthesizes for `session_id`:
/// `id` is the session id, the payload carries only `sessionId`, `error`
/// and `timestamp` — no outcome, score, flags or telemetry, since the
/// runtime is dead and cannot produce them.
pub fn session_failed_envelope(session_id: &str, error: &GameCoreError) -> String {
    Envelope::new(
        session_id,
        message_type::SESSION_FAILED,
        serde_json::json!({
            "sessionId": session_id,
            "error": error.to_value(),
            "timestamp": protocol::now_ms(),
        }),
    )
    .to_json()
}

/// The `engine.error` envelope for a non-session runtime error.
pub fn engine_error_envelope(id: &str, error: &GameCoreError) -> String {
    Envelope::new(
        id,
        message_type::ENGINE_ERROR,
        serde_json::json!({ "error": error.to_value() }),
    )
    .to_json()
}

/// `"<ErrorType>: <first line of message>"` — what a native send failure
/// reports. No stack trace, no further lines: the first line of a Java or
/// Objective-C exception message is the diagnosis, the rest is noise that
/// must not leak to the host.
pub fn sanitize_exception_message(error_type: &str, message: &str) -> String {
    let type_name = if error_type.trim().is_empty() {
        "Throwable"
    } else {
        error_type.trim()
    };
    let first_line = message.lines().next().unwrap_or("").trim();
    format!("{type_name}: {first_line}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn triggers_carry_the_wire_codes() {
        assert_eq!(
            RuntimeFailureTrigger::GenerationChange.error_code(),
            "runtime_recreated"
        );
        assert_eq!(
            RuntimeFailureTrigger::Unreachable.error_code(),
            "runtime_unreachable"
        );
        assert_eq!(
            RuntimeFailureTrigger::SurfaceLost.error_code(),
            "runtime_surface_lost"
        );
        assert_eq!(
            RuntimeFailureTrigger::SurfaceLost.error(),
            GameCoreError::new(
                "runtime_surface_lost",
                RuntimeFailureTrigger::SurfaceLost.default_message()
            )
        );
    }

    #[test]
    fn error_omits_absent_details_and_rejects_malformed_ones() {
        let error = GameCoreError::new("invalid_payload", "nope");
        assert_eq!(
            error.to_value(),
            serde_json::json!({"code": "invalid_payload", "message": "nope"})
        );
        let with = error.clone().with_details(
            serde_json::json!({"field": "level"})
                .as_object()
                .unwrap()
                .clone(),
        );
        assert_eq!(
            with.to_value(),
            serde_json::json!({"code": "invalid_payload", "message": "nope", "details": {"field": "level"}})
        );
        assert_eq!(GameCoreError::from_value(&with.to_value()), Some(with));
        assert_eq!(GameCoreError::from_value(&error.to_value()), Some(error));
        assert_eq!(
            GameCoreError::from_value(
                &serde_json::json!({"code": "x", "message": "y", "details": "nope"})
            ),
            None
        );
        assert_eq!(
            GameCoreError::from_value(&serde_json::json!({"code": "x"})),
            None
        );
        assert_eq!(GameCoreError::from_value(&serde_json::json!("x")), None);
    }

    #[test]
    fn session_failed_carries_only_the_failure() {
        let json = session_failed_envelope("s1", &RuntimeFailureTrigger::Unreachable.error());
        let envelope = Envelope::parse(&json).unwrap();
        assert_eq!(envelope.id, "s1");
        assert_eq!(envelope.kind, "session.failed");
        assert_eq!(envelope.payload_str("sessionId"), Some("s1"));
        assert_eq!(
            envelope.payload.get("error"),
            Some(
                &serde_json::json!({"code": "runtime_unreachable", "message": RuntimeFailureTrigger::Unreachable.default_message()})
            )
        );
        assert!(envelope.payload.get("timestamp").is_some_and(Value::is_u64));
        for absent in ["outcome", "flags", "telemetry", "mode", "level", "score"] {
            assert!(
                envelope.payload.get(absent).is_none(),
                "{absent} must be absent"
            );
        }
    }

    #[test]
    fn engine_error_wraps_the_error() {
        let envelope = Envelope::parse(&engine_error_envelope(
            "native-bridge",
            &GameCoreError::runtime_exception("IllegalStateException: boom"),
        ))
        .unwrap();
        assert_eq!(envelope.kind, "engine.error");
        assert_eq!(envelope.payload.len(), 1);
        assert_eq!(envelope.payload["error"]["code"], "runtime_exception");
    }

    #[test]
    fn sanitized_messages_keep_the_type_and_first_line_only() {
        assert_eq!(
            sanitize_exception_message(
                "InvocationTargetException",
                "UnitySendMessage failed\n\tat com.unity3d.player.UnityPlayer..."
            ),
            "InvocationTargetException: UnitySendMessage failed"
        );
        assert_eq!(sanitize_exception_message("", "x"), "Throwable: x");
        assert_eq!(sanitize_exception_message("Err", ""), "Err: ");
    }
}
