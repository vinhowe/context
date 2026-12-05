//! Opaque 256-bit post-quantum (`ctx_s2_...`) guest share link minting, revocation, and owner-only HTTP API.
//!
//! Each share link is backed by a 256-bit CSPRNG opaque token indexed in Cloudflare KV under
//! `tok:<sha256_hex(token)>`, with instant revocation via KV delete + `jti:<jti>` / `board_epoch:<id>`.

use crate::AppState;
use crate::hub::RevokeEvent;
use crate::share_kv::{
    KV_TOKEN_KEY_PREFIX, KvShareTokenRecord, delete_kv_value, is_kv_configured,
    mint_opaque_v2_token, put_kv_value,
};
use crate::store::ShareLinkRecord;
use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use canvas_schema::BoardId;
use serde::{Deserialize, Serialize};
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

#[derive(Debug, Clone, Default)]
pub struct ShareConfig {
    pub share_origin: String,
    pub kv_account_id: Option<String>,
    pub kv_namespace_id: Option<String>,
    pub kv_api_token: Option<String>,
    #[cfg(test)]
    pub allow_local_only: bool,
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
    #[serde(default)]
    pub mcp: bool,
    pub ttl_secs: Option<u64>,
    pub nickname: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct CreateShareResponse {
    pub url: String,
    pub token: String,
    pub mcp: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mcp_url: Option<String>,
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

const fn is_share_configured(cfg: &ShareConfig) -> bool {
    #[cfg(test)]
    if cfg.allow_local_only {
        return true;
    }
    is_kv_configured(cfg)
}

/// Owner-only: list active (unrevoked, unexpired) share links for a board.
pub async fn list_shares_handler(
    Query(query): Query<ListSharesQuery>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<ListSharesResponse>, (StatusCode, Json<ShareErrorBody>)> {
    if !is_valid_board_id(&query.board_id) {
        return Err(share_err(StatusCode::BAD_REQUEST, "invalid board_id"));
    }
    let configured = is_share_configured(&state.config.share);
    let links = state
        .store
        .list_active_share_links(&query.board_id, now_unix_secs());
    Ok(Json(ListSharesResponse {
        configured,
        share_origin: state.config.share.share_origin.clone(),
        links,
    }))
}

/// Owner-only: mint a new expiring post-quantum opaque (`ctx_s2_...`) guest share link and persist its hash.
pub async fn create_share_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CreateShareRequest>,
) -> Result<(StatusCode, Json<CreateShareResponse>), (StatusCode, Json<ShareErrorBody>)> {
    if !is_valid_board_id(&req.board_id) {
        return Err(share_err(StatusCode::BAD_REQUEST, "invalid board_id"));
    }
    if !is_share_configured(&state.config.share) {
        return Err(share_err(
            StatusCode::SERVICE_UNAVAILABLE,
            "share links are not configured on this server (missing Cloudflare KV credentials)",
        ));
    }

    let ttl = req
        .ttl_secs
        .unwrap_or(DEFAULT_TTL_SECS)
        .clamp(MIN_TTL_SECS, MAX_TTL_SECS);
    let iat = now_unix_secs();
    let exp = iat.saturating_add(ttl);
    let jti = random_jti().map_err(|e| share_err(StatusCode::INTERNAL_SERVER_ERROR, &e))?;
    let nickname = sanitize_nickname(req.nickname.as_deref());
    let (token, token_hash) =
        mint_opaque_v2_token().map_err(|e| share_err(StatusCode::INTERNAL_SERVER_ERROR, &e))?;

    if is_kv_configured(&state.config.share) {
        let kv_record = KvShareTokenRecord {
            v: 2,
            b: req.board_id.clone(),
            r: req.role,
            mcp: req.mcp,
            iat,
            exp,
            jti: jti.clone(),
            n: nickname.clone(),
        };
        let kv_json = serde_json::to_string(&kv_record)
            .map_err(|e| share_err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
        let kv_key = format!("{KV_TOKEN_KEY_PREFIX}{token_hash}");
        if !put_kv_value(
            &state.http_client,
            &state.config.share,
            &kv_key,
            &kv_json,
            Some(ttl),
        )
        .await
        {
            return Err(share_err(
                StatusCode::SERVICE_UNAVAILABLE,
                "could not sync share token to Cloudflare KV",
            ));
        }
    }

    let origin = state.config.share.share_origin.trim_end_matches('/');
    let url = format!("{origin}/s/{token}");
    let mcp_url = req.mcp.then(|| format!("{origin}/mcp"));

    let record = ShareLinkRecord {
        jti: jti.clone(),
        board_id: req.board_id.clone(),
        role: req.role.as_str().to_owned(),
        mcp: req.mcp,
        nickname: nickname.clone(),
        iat,
        exp,
        revoked_at: None,
        token_hash: Some(token_hash),
        url: Some(url.clone()),
    };
    state
        .store
        .insert_share_link(&record)
        .map_err(|e| share_err(StatusCode::INTERNAL_SERVER_ERROR, &e))?;

    Ok((
        StatusCode::CREATED,
        Json(CreateShareResponse {
            url,
            token,
            mcp: req.mcp,
            mcp_url,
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
        let hashes = state.store.list_active_board_token_hashes(board_id);
        let count = state
            .store
            .revoke_all_board_share_links(board_id, now)
            .map_err(|e| share_err(StatusCode::INTERNAL_SERVER_ERROR, &e))?;
        state
            .hub
            .broadcast_revoke(RevokeEvent::Board(BoardId(board_id.to_owned())));
        let kv_key = format!("board_epoch:{board_id}");
        let mut edge_synced = put_kv_value(
            &state.http_client,
            &state.config.share,
            &kv_key,
            &now.to_string(),
            None,
        )
        .await;
        for hash in hashes {
            let tok_key = format!("{KV_TOKEN_KEY_PREFIX}{hash}");
            edge_synced &= delete_kv_value(&state.http_client, &state.config.share, &tok_key).await;
        }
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
    let mut edge_synced = put_kv_value(
        &state.http_client,
        &state.config.share,
        &format!("jti:{jti}"),
        "1",
        Some(remaining_ttl),
    )
    .await;
    if let Some(hash) = record.as_ref().and_then(|r| r.token_hash.as_deref()) {
        let tok_key = format!("{KV_TOKEN_KEY_PREFIX}{hash}");
        edge_synced &= delete_kv_value(&state.http_client, &state.config.share, &tok_key).await;
    }
    Ok(Json(RevokeShareResponse {
        ok: true,
        revoked_count: usize::from(record.is_some()),
        edge_synced,
    }))
}
