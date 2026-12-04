//! Pure sync wire-protocol helpers shared by Web (`sync.ts`, `agent-turn-state.ts`)
//! and iPad (`CanvasSyncProtocol.swift`, `CanvasEngineBridgeSync.swift`).

use serde::Serialize;
use serde_json::Value;

/// WebSocket close code: guest or owner token expired.
pub const SYNC_CLOSE_EXPIRED: u32 = 4001;
/// WebSocket close code: guest or owner token revoked.
pub const SYNC_CLOSE_REVOKED: u32 = 4003;
/// WebSocket close code: board deleted on server.
pub const SYNC_CLOSE_BOARD_DELETED: u32 = 4004;

/// Disposition: retry with backoff.
pub const SYNC_DISPOSITION_RETRY: u8 = 0;
/// Disposition: terminal auth failure (expired).
pub const SYNC_DISPOSITION_EXPIRED: u8 = 1;
/// Disposition: terminal auth failure (revoked).
pub const SYNC_DISPOSITION_REVOKED: u8 = 2;
/// Disposition: terminal board deletion.
pub const SYNC_DISPOSITION_DELETED: u8 = 3;

/// Classify a WebSocket close code into retry vs terminal auth/delete disposition.
#[must_use]
pub const fn classify_sync_close_code(code: u32) -> u8 {
    match code {
        SYNC_CLOSE_EXPIRED => SYNC_DISPOSITION_EXPIRED,
        SYNC_CLOSE_REVOKED => SYNC_DISPOSITION_REVOKED,
        SYNC_CLOSE_BOARD_DELETED => SYNC_DISPOSITION_DELETED,
        _ => SYNC_DISPOSITION_RETRY,
    }
}

/// Classify an HTTP auth probe / sync status code into retry vs terminal expired/revoked.
#[must_use]
pub const fn classify_sync_http_status(status: u32) -> u8 {
    match status {
        401 => SYNC_DISPOSITION_EXPIRED,
        403 => SYNC_DISPOSITION_REVOKED,
        _ => SYNC_DISPOSITION_RETRY,
    }
}

/// Normalize a server base URL to `ws://` / `wss://` without leading or trailing slashes.
#[must_use]
pub fn normalize_ws_base(raw: &str) -> String {
    let base = raw.trim_matches('/');
    if let Some(rest) = base.strip_prefix("https://") {
        return format!("wss://{rest}");
    }
    if let Some(rest) = base.strip_prefix("http://") {
        return format!("ws://{rest}");
    }
    base.to_owned()
}

/// Normalize a server base URL to `http://` / `https://` without leading or trailing slashes.
#[must_use]
pub fn normalize_http_base(raw: &str) -> String {
    let base = raw.trim_matches('/');
    if let Some(rest) = base.strip_prefix("wss://") {
        return format!("https://{rest}");
    }
    if let Some(rest) = base.strip_prefix("ws://") {
        return format!("http://{rest}");
    }
    base.to_owned()
}

/// Fast-path check whether an incoming WebSocket text payload looks like a JSON sync envelope.
#[must_use]
pub fn looks_like_sync_envelope(text: &str) -> bool {
    let head: String = text.chars().take(64).collect();
    head.contains("\"type\":") || head.contains("\"type\" :")
}

/// Extract a non-empty board title from a server `{"type":"board_meta","title":"..."}` broadcast.
#[must_use]
pub fn extract_board_meta_title(raw: &str) -> Option<String> {
    if !raw.contains("\"board_meta\"") {
        return None;
    }
    let Value::Object(obj) = serde_json::from_str::<Value>(raw).ok()? else {
        return None;
    };
    if obj.get("type").and_then(Value::as_str) != Some("board_meta") {
        return None;
    }
    let trimmed = obj.get("title").and_then(Value::as_str)?.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

#[derive(Debug, Serialize)]
struct AgentTurnMeta<'a> {
    turn_id: &'a str,
    op_count: usize,
}

/// Fast-path extractor for incoming `committed` / `text_update` sync frames carrying an `agent_turn`.
/// Returns `{"turn_id":"...","op_count":N}` or `"null"`.
#[must_use]
pub fn extract_agent_turn_json(raw: &str) -> String {
    if !raw.contains("\"agent_turn\"") {
        return "null".to_owned();
    }
    let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(raw) else {
        return "null".to_owned();
    };
    let Some(kind) = obj.get("type").and_then(Value::as_str) else {
        return "null".to_owned();
    };
    if kind != "committed" && kind != "text_update" {
        return "null".to_owned();
    }
    let Some(turn_id) = obj.get("agent_turn").and_then(Value::as_str) else {
        return "null".to_owned();
    };
    if turn_id.trim().is_empty() {
        return "null".to_owned();
    }
    let op_count = obj
        .get("ops")
        .and_then(Value::as_array)
        .map_or(1, |ops| ops.len().max(1));
    serde_json::to_string(&AgentTurnMeta { turn_id, op_count })
        .unwrap_or_else(|_| "null".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_close_codes_and_http_statuses() {
        assert_eq!(classify_sync_close_code(4001), SYNC_DISPOSITION_EXPIRED);
        assert_eq!(classify_sync_close_code(4003), SYNC_DISPOSITION_REVOKED);
        assert_eq!(classify_sync_close_code(4004), SYNC_DISPOSITION_DELETED);
        assert_eq!(classify_sync_close_code(1006), SYNC_DISPOSITION_RETRY);

        assert_eq!(classify_sync_http_status(401), SYNC_DISPOSITION_EXPIRED);
        assert_eq!(classify_sync_http_status(403), SYNC_DISPOSITION_REVOKED);
        assert_eq!(classify_sync_http_status(404), SYNC_DISPOSITION_RETRY);
    }

    #[test]
    fn normalizes_ws_and_http_bases_and_envelopes() {
        assert_eq!(
            normalize_ws_base("https://example.com///"),
            "wss://example.com"
        );
        assert_eq!(
            normalize_ws_base("http://localhost:4511/"),
            "ws://localhost:4511"
        );
        assert_eq!(
            normalize_http_base("wss://example.com/"),
            "https://example.com"
        );
        assert_eq!(
            normalize_http_base("ws://localhost:4511/"),
            "http://localhost:4511"
        );
        assert!(looks_like_sync_envelope(r#"{"type":"committed","seq":1}"#));
        assert!(looks_like_sync_envelope(r#"{"type" : "hello"}"#));
        assert!(!looks_like_sync_envelope("plain text"));
    }

    #[test]
    fn extracts_board_meta_title_and_agent_turn() {
        assert_eq!(
            extract_board_meta_title(r#"{"type":"board_meta","title":"  Physics Notes  "}"#),
            Some("Physics Notes".to_owned())
        );
        assert_eq!(
            extract_board_meta_title(r#"{"type":"board_meta","title":"   "}"#),
            None
        );
        assert_eq!(
            extract_board_meta_title(r#"{"type":"committed","seq":1}"#),
            None
        );

        assert_eq!(
            extract_agent_turn_json(
                r#"{"type":"committed","ops":[{"op":"remove"},{"op":"remove"}],"agent_turn":"turn-42"}"#
            ),
            r#"{"turn_id":"turn-42","op_count":2}"#
        );
        assert_eq!(
            extract_agent_turn_json(r#"{"type":"text_update","agent_turn":"turn-43"}"#),
            r#"{"turn_id":"turn-43","op_count":1}"#
        );
        assert_eq!(
            extract_agent_turn_json(r#"{"type":"presence","agent_turn":"turn-44"}"#),
            "null"
        );
        assert_eq!(
            extract_agent_turn_json(r#"{"type":"committed","agent_turn":"   "}"#),
            "null"
        );
    }
}
