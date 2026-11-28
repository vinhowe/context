//! Asymmetric Ed25519 guest share link minting, verification, revocation, and owner-only HTTP API.
//!
//! Asymmetric key contract shared with `apps/canvas-share-worker`:
//! - Neutron holds ONLY the 32-byte Ed25519 private seed (`CANVAS_SHARE_SIGNING_KEY`, base64url no-pad).
//! - Cloudflare Worker holds ONLY the derived 32-byte Ed25519 public key (`SHARE_VERIFY_KEYS_JSON`),
//!   verified via `WebCrypto` `Ed25519` over the ASCII bytes of `<base64url(payload_json)>`.

use crate::AppState;
use crate::hub::RevokeEvent;
use crate::store::ShareLinkRecord;
use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use canvas_schema::BoardId;
#[cfg(test)]
use ed25519_dalek::{Signature, Verifier};
use ed25519_dalek::{Signer, SigningKey};
use serde::{Deserialize, Serialize};
use std::fmt::Write as _;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use subtle::ConstantTimeEq;

pub const DEFAULT_TTL_SECS: u64 = 7 * 24 * 3600;
pub const MIN_TTL_SECS: u64 = 60;
pub const MAX_TTL_SECS: u64 = 90 * 24 * 3600;
pub const MAX_NICKNAME_LEN: usize = 48;
pub const MIN_SECRET_LEN: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShareRole {
    View,
    Edit,
}

impl ShareRole {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::View => "view",
            Self::Edit => "edit",
        }
    }

    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "view" => Some(Self::View),
            "edit" => Some(Self::Edit),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShareClaims {
    pub v: u8,
    pub b: String,
    pub r: ShareRole,
    pub iat: u64,
    pub exp: u64,
    pub jti: String,
    pub kid: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub n: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ShareConfig {
    pub share_origin: String,
    pub active_kid: String,
    /// Base64url-encoded 32-byte Ed25519 private signing seed (never leaves Neutron).
    pub signing_key_b64: Option<String>,
    pub kv_account_id: Option<String>,
    pub kv_namespace_id: Option<String>,
    pub kv_api_token: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ListSharesQuery {
    pub board_id: String,
}

#[derive(Debug, Serialize)]
pub struct ListSharesResponse {
    pub configured: bool,
    pub share_origin: String,
    pub links: Vec<ShareLinkRecord>,
}

#[derive(Debug, Deserialize)]
pub struct CreateShareRequest {
    pub board_id: String,
    pub role: ShareRole,
    pub ttl_secs: Option<u64>,
    pub nickname: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct CreateShareResponse {
    pub url: String,
    pub jti: String,
    pub board_id: String,
    pub role: ShareRole,
    pub nickname: Option<String>,
    pub iat: u64,
    pub exp: u64,
}

#[derive(Debug, Deserialize)]
pub struct RevokeShareRequest {
    pub jti: Option<String>,
    pub board_id: Option<String>,
    #[serde(default)]
    pub revoke_all: bool,
}

#[derive(Debug, Serialize)]
pub struct RevokeShareResponse {
    pub ok: bool,
    pub revoked_count: usize,
    pub edge_synced: bool,
}

#[derive(Debug, Serialize)]
pub struct ShareErrorBody {
    pub error: String,
}

#[must_use]
pub fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[must_use]
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && bool::from(a.ct_eq(b))
}

#[must_use]
pub fn is_valid_board_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[must_use]
pub fn sanitize_nickname(raw: Option<&str>) -> Option<String> {
    let cleaned: String = raw?
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_NICKNAME_LEN)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_owned())
    }
}

/// Decode a base64url-encoded 32-byte Ed25519 private signing seed.
///
/// # Errors
/// Returns an error string if the input is not valid base64url or not 32 bytes.
pub fn parse_signing_key(seed_b64: &str) -> Result<SigningKey, String> {
    let raw = URL_SAFE_NO_PAD
        .decode(seed_b64.trim())
        .map_err(|_| "CANVAS_SHARE_SIGNING_KEY must be base64url (no padding)".to_owned())?;
    let seed: [u8; 32] = raw
        .try_into()
        .map_err(|_| "CANVAS_SHARE_SIGNING_KEY must decode to exactly 32 bytes".to_owned())?;
    Ok(SigningKey::from_bytes(&seed))
}

/// Sign `ShareClaims` into `<base64url(payload)>.<base64url(ed25519_sig)>`.
///
/// # Errors
/// Returns an error string if serialization fails.
pub fn mint_token(claims: &ShareClaims, signing_key: &SigningKey) -> Result<String, String> {
    let payload_json =
        serde_json::to_vec(claims).map_err(|e| format!("serialize share claims: {e}"))?;
    let payload_b64 = URL_SAFE_NO_PAD.encode(payload_json);
    let sig = signing_key.sign(payload_b64.as_bytes());
    let sig_b64 = URL_SAFE_NO_PAD.encode(sig.to_bytes());
    Ok(format!("{payload_b64}.{sig_b64}"))
}

/// Verify an Ed25519 share token against a 32-byte public verifying key and `now_secs`.
///
/// # Errors
/// Returns an error string if the token format, signature, version, or expiry is invalid.
#[cfg(test)]
pub fn verify_token(
    token: &str,
    verifying_key: &ed25519_dalek::VerifyingKey,
    now_secs: u64,
) -> Result<ShareClaims, String> {
    let (payload_b64, sig_b64) = token
        .split_once('.')
        .ok_or_else(|| "malformed token".to_owned())?;
    if sig_b64.contains('.') {
        return Err("malformed token".to_owned());
    }
    let sig_raw = URL_SAFE_NO_PAD
        .decode(sig_b64)
        .map_err(|_| "invalid signature encoding".to_owned())?;
    let sig_arr: [u8; 64] = sig_raw
        .try_into()
        .map_err(|_| "invalid signature length".to_owned())?;
    let sig = Signature::from_bytes(&sig_arr);
    verifying_key
        .verify(payload_b64.as_bytes(), &sig)
        .map_err(|_| "invalid signature".to_owned())?;
    let payload_bytes = URL_SAFE_NO_PAD
        .decode(payload_b64)
        .map_err(|_| "invalid payload encoding".to_owned())?;
    let claims: ShareClaims =
        serde_json::from_slice(&payload_bytes).map_err(|_| "invalid claims json".to_owned())?;
    if claims.v != 1 || !is_valid_board_id(&claims.b) || claims.exp <= now_secs {
        return Err("expired or invalid claims".to_owned());
    }
    Ok(claims)
}

fn random_jti() -> Result<String, String> {
    let mut buf = [0_u8; 16];
    getrandom::fill(&mut buf).map_err(|e| format!("csprng failed: {e}"))?;
    Ok(URL_SAFE_NO_PAD.encode(buf))
}

fn share_err(status: StatusCode, msg: &str) -> (StatusCode, Json<ShareErrorBody>) {
    (
        status,
        Json(ShareErrorBody {
            error: msg.to_owned(),
        }),
    )
}

/// Owner-only: list active (unrevoked, unexpired) share links for a board.
pub async fn list_shares_handler(
    Query(query): Query<ListSharesQuery>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<ListSharesResponse>, (StatusCode, Json<ShareErrorBody>)> {
    if !is_valid_board_id(&query.board_id) {
        return Err(share_err(StatusCode::BAD_REQUEST, "invalid board_id"));
    }
    let configured = state
        .config
        .share
        .signing_key_b64
        .as_deref()
        .is_some_and(|k| parse_signing_key(k).is_ok());
    let links = state
        .store
        .list_active_share_links(&query.board_id, now_unix_secs());
    Ok(Json(ListSharesResponse {
        configured,
        share_origin: state.config.share.share_origin.clone(),
        links,
    }))
}

/// Owner-only: mint a new expiring Ed25519 guest share link and persist its metadata.
pub async fn create_share_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CreateShareRequest>,
) -> Result<(StatusCode, Json<CreateShareResponse>), (StatusCode, Json<ShareErrorBody>)> {
    if !is_valid_board_id(&req.board_id) {
        return Err(share_err(StatusCode::BAD_REQUEST, "invalid board_id"));
    }
    let Some(seed_b64) = state.config.share.signing_key_b64.as_deref() else {
        return Err(share_err(
            StatusCode::SERVICE_UNAVAILABLE,
            "share links are not configured on this server (missing CANVAS_SHARE_SIGNING_KEY)",
        ));
    };
    let signing_key =
        parse_signing_key(seed_b64).map_err(|e| share_err(StatusCode::SERVICE_UNAVAILABLE, &e))?;

    let ttl = req
        .ttl_secs
        .unwrap_or(DEFAULT_TTL_SECS)
        .clamp(MIN_TTL_SECS, MAX_TTL_SECS);
    let iat = now_unix_secs();
    let exp = iat.saturating_add(ttl);
    let jti = random_jti().map_err(|e| share_err(StatusCode::INTERNAL_SERVER_ERROR, &e))?;
    let nickname = sanitize_nickname(req.nickname.as_deref());
    let claims = ShareClaims {
        v: 1,
        b: req.board_id.clone(),
        r: req.role,
        iat,
        exp,
        jti: jti.clone(),
        kid: state.config.share.active_kid.clone(),
        n: nickname.clone(),
    };
    let token = mint_token(&claims, &signing_key)
        .map_err(|e| share_err(StatusCode::INTERNAL_SERVER_ERROR, &e))?;
    let record = ShareLinkRecord {
        jti: jti.clone(),
        board_id: req.board_id.clone(),
        role: req.role.as_str().to_owned(),
        nickname: nickname.clone(),
        iat,
        exp,
        revoked_at: None,
    };
    state
        .store
        .insert_share_link(&record)
        .map_err(|e| share_err(StatusCode::INTERNAL_SERVER_ERROR, &e))?;

    let origin = state.config.share.share_origin.trim_end_matches('/');
    let url = format!("{origin}/s/{token}");
    Ok((
        StatusCode::CREATED,
        Json(CreateShareResponse {
            url,
            jti,
            board_id: req.board_id,
            role: req.role,
            nickname,
            iat,
            exp,
        }),
    ))
}

/// Owner-only: revoke a single share link (`jti`) or all active links for a `board_id`.
pub async fn revoke_share_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<RevokeShareRequest>,
) -> Result<Json<RevokeShareResponse>, (StatusCode, Json<ShareErrorBody>)> {
    let now = now_unix_secs();
    if req.revoke_all {
        let Some(board_id) = req.board_id.as_deref().filter(|id| is_valid_board_id(id)) else {
            return Err(share_err(
                StatusCode::BAD_REQUEST,
                "board_id is required when revoke_all is true",
            ));
        };
        let count = state
            .store
            .revoke_all_board_share_links(board_id, now)
            .map_err(|e| share_err(StatusCode::INTERNAL_SERVER_ERROR, &e))?;
        state
            .hub
            .broadcast_revoke(RevokeEvent::Board(BoardId(board_id.to_owned())));
        let kv_key = format!("board_epoch:{board_id}");
        let edge_synced = push_kv_revocation(
            &state.http_client,
            &state.config.share,
            &kv_key,
            &now.to_string(),
            None,
        )
        .await;
        return Ok(Json(RevokeShareResponse {
            ok: true,
            revoked_count: count,
            edge_synced,
        }));
    }

    let Some(jti) = req
        .jti
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 64 && is_valid_board_id(s))
    else {
        return Err(share_err(
            StatusCode::BAD_REQUEST,
            "valid jti or revoke_all+board_id is required",
        ));
    };

    let record = state
        .store
        .revoke_share_link(jti, now)
        .map_err(|e| share_err(StatusCode::INTERNAL_SERVER_ERROR, &e))?;
    state.hub.broadcast_revoke(RevokeEvent::Jti(jti.to_owned()));
    let remaining_ttl = record
        .as_ref()
        .map_or(DEFAULT_TTL_SECS, |r| r.exp.saturating_sub(now))
        .max(60);
    let kv_key = format!("jti:{jti}");
    let edge_synced = push_kv_revocation(
        &state.http_client,
        &state.config.share,
        &kv_key,
        "1",
        Some(remaining_ttl),
    )
    .await;
    Ok(Json(RevokeShareResponse {
        ok: true,
        revoked_count: usize::from(record.is_some()),
        edge_synced,
    }))
}

async fn push_kv_revocation(
    http: &reqwest::Client,
    cfg: &ShareConfig,
    key: &str,
    value: &str,
    ttl_secs: Option<u64>,
) -> bool {
    let (Some(account_id), Some(ns_id), Some(token)) = (
        cfg.kv_account_id.as_deref(),
        cfg.kv_namespace_id.as_deref(),
        cfg.kv_api_token.as_deref(),
    ) else {
        return false;
    };
    let encoded_key = percent_encode_kv_key(key);
    let mut url = format!(
        "https://api.cloudflare.com/client/v4/accounts/{account_id}/storage/kv/namespaces/{ns_id}/values/{encoded_key}"
    );
    if let Some(ttl) = ttl_secs {
        let _ = write!(url, "?expiration_ttl={}", ttl.max(60));
    }
    match http
        .put(&url)
        .bearer_auth(token)
        .body(value.to_owned())
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => true,
        Ok(resp) => {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            eprintln!("[canvas-server] KV revocation failed for {key} ({status}): {body}");
            false
        }
        Err(err) => {
            eprintln!("[canvas-server] KV revocation request error for {key}: {err}");
            false
        }
    }
}

fn percent_encode_kv_key(key: &str) -> String {
    let mut out = String::with_capacity(key.len() + 8);
    for b in key.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}
