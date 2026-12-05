//! Per-connection WebSocket authorization, peer identity resolution, and Layer-4 guest header validation.

use crate::share::{ShareRole, validate_guest_claims};
use crate::store::{BoardStore, is_valid_resource_id};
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
}

impl SocketPolicy {
    #[must_use]
    pub fn owner_with_peer(peer: Option<TailscalePeer>) -> Self {
        let device_name = peer.map(|p| p.device_name);
        Self {
            is_guest: false,
            can_write: true,
            expires_at_unix: None,
            share_jti: None,
            nickname: None,
            device_name,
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
    is_revoked: impl FnOnce(&str) -> bool,
) -> Result<SocketPolicy, StatusCode> {
    if !is_valid_resource_id(board_id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let claims = validate_guest_claims(headers, expected_secret, now_secs, is_revoked)?;
    if claims.board_id.0 != board_id {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(SocketPolicy {
        is_guest: true,
        can_write: claims.role == ShareRole::Edit,
        expires_at_unix: Some(claims.exp),
        share_jti: Some(claims.jti),
        nickname: claims.nickname,
        device_name: None,
    })
}
