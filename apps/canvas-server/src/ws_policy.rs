//! Per-connection WebSocket authorization, peer identity resolution, and Layer-4 guest header validation.

use crate::share::{
    MIN_SECRET_LEN, ShareRole, constant_time_eq, is_valid_board_id, sanitize_nickname,
};
use crate::store::BoardStore;
use crate::tailscale::TailscalePeer;
use axum::http::{HeaderMap, StatusCode};
use canvas_schema::{ClientId, ClientKind};

/// Per-connection authorization & lifecycle policy (owner vs Cloudflare Worker guest).
#[derive(Debug, Clone)]
pub struct SocketPolicy {
    pub is_guest: bool,
    pub can_write: bool,
    pub expires_at_unix: Option<u64>,
    pub share_jti: Option<String>,
    pub nickname: Option<String>,
    pub device_name: Option<String>,
    #[expect(dead_code, reason = "Tailscale peer identity field")]
    pub device_id: Option<String>,
}

impl SocketPolicy {
    #[must_use]
    pub fn owner_with_peer(peer: Option<TailscalePeer>) -> Self {
        let (device_name, device_id) = match peer {
            Some(p) => (
                Some(p.device_name),
                (!p.stable_id.is_empty()).then_some(p.stable_id),
            ),
            None => (None, None),
        };
        Self {
            is_guest: false,
            can_write: true,
            expires_at_unix: None,
            share_jti: None,
            nickname: None,
            device_name,
            device_id,
        }
    }

    #[must_use]
    pub fn is_revoked_in(&self, store: &BoardStore) -> bool {
        self.is_guest
            && self
                .share_jti
                .as_deref()
                .is_some_and(|jti| store.is_share_revoked(jti))
    }

    #[must_use]
    pub fn effective_client_id(&self, existing: Option<&ClientId>, incoming: ClientId) -> ClientId {
        if let Some(id) = existing {
            return id.clone();
        }
        if self.is_guest {
            let jti = self.share_jti.as_deref().unwrap_or("anon");
            return ClientId(format!("guest:{jti}:{}", incoming.0));
        }
        incoming
    }
}

pub fn resolve_display_name(policy: &SocketPolicy, incoming: String, is_agent: bool) -> String {
    if policy.is_guest {
        if let Some(nick) = &policy.nickname {
            return nick.clone();
        }
        let trimmed = incoming.trim();
        if trimmed.is_empty() || trimmed == "Web" {
            return "Guest".to_owned();
        }
        return trimmed.chars().take(48).collect();
    }
    if is_agent {
        return incoming;
    }
    if let Some(device_name) = policy
        .device_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return device_name.to_owned();
    }
    incoming
}

#[must_use]
pub const fn resolve_client_kind(
    policy: &SocketPolicy,
    incoming: ClientKind,
    is_agent: bool,
) -> ClientKind {
    if policy.is_guest {
        ClientKind::Guest
    } else if is_agent {
        ClientKind::Agent
    } else {
        match incoming {
            ClientKind::Ipad => ClientKind::Ipad,
            ClientKind::Desktop => ClientKind::Desktop,
            ClientKind::Web | ClientKind::Agent | ClientKind::Guest => ClientKind::Web,
        }
    }
}

/// Validate all Layer-4 Worker-injected headers on the dedicated guest listener.
///
/// # Errors
/// Returns an HTTP error status code if any required header is missing, mismatched, or expired.
pub fn validate_guest_headers(
    headers: &HeaderMap,
    board_id: &str,
    expected_secret: Option<&str>,
    now_secs: u64,
    is_revoked: impl Fn(&str) -> bool,
) -> Result<SocketPolicy, StatusCode> {
    if !is_valid_board_id(board_id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let Some(secret) = expected_secret.filter(|s| s.len() >= MIN_SECRET_LEN) else {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    };
    let provided_secret =
        header_str(headers, "x-canvas-origin-secret").ok_or(StatusCode::UNAUTHORIZED)?;
    if !constant_time_eq(provided_secret.as_bytes(), secret.as_bytes()) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    if header_str(headers, "x-canvas-guest") != Some("1") {
        return Err(StatusCode::FORBIDDEN);
    }
    if header_str(headers, "x-canvas-board-id") != Some(board_id) {
        return Err(StatusCode::FORBIDDEN);
    }
    let role = header_str(headers, "x-canvas-role")
        .and_then(ShareRole::parse)
        .ok_or(StatusCode::FORBIDDEN)?;
    let exp: u64 = header_str(headers, "x-canvas-share-exp")
        .and_then(|s| s.parse().ok())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if exp <= now_secs {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let jti = header_str(headers, "x-canvas-share-jti")
        .filter(|s| !s.is_empty() && s.len() <= 64 && is_valid_board_id(s))
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if is_revoked(jti) {
        return Err(StatusCode::FORBIDDEN);
    }
    let nickname = sanitize_nickname(header_str(headers, "x-canvas-nickname"));
    Ok(SocketPolicy {
        is_guest: true,
        can_write: role == ShareRole::Edit,
        expires_at_unix: Some(exp),
        share_jti: Some(jti.to_owned()),
        nickname,
        device_name: None,
        device_id: None,
    })
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
}
