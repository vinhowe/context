//! Opaque 256-bit post-quantum (`ctx_s2_...`) share token generation, SHA-256 hashing, and Cloudflare KV sync.

use crate::share::{ShareConfig, ShareRole};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fmt::Write as _;

pub const OPAQUE_V2_PREFIX: &str = "ctx_s2_";
pub const KV_TOKEN_KEY_PREFIX: &str = "tok:";

/// Claims persisted in Cloudflare KV under `tok:<sha256_hex(token)>`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KvShareTokenRecord {
    pub v: u8,
    pub b: String,
    pub r: ShareRole,
    pub mcp: bool,
    pub iat: u64,
    pub exp: u64,
    pub jti: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub n: Option<String>,
}

/// True when Cloudflare KV REST API credentials are configured on `ShareConfig`.
#[must_use]
pub const fn is_kv_configured(cfg: &ShareConfig) -> bool {
    cfg.kv_account_id.is_some() && cfg.kv_namespace_id.is_some() && cfg.kv_api_token.is_some()
}

/// Mint a 256-bit CSPRNG opaque share token (`ctx_s2_<43-base64url>`) and its lowercase hex `SHA-256` hash.
///
/// # Errors
/// Returns an error string if OS CSPRNG fails.
pub fn mint_opaque_v2_token() -> Result<(String, String), String> {
    let mut entropy = [0_u8; 32];
    getrandom::fill(&mut entropy).map_err(|e| format!("csprng failed: {e}"))?;
    let token = format!("{OPAQUE_V2_PREFIX}{}", URL_SAFE_NO_PAD.encode(entropy));
    let hash = hash_share_token(&token);
    Ok((token, hash))
}

/// Compute lowercase hex `SHA-256` of a plaintext share token for KV/SQLite indexing.
#[must_use]
pub fn hash_share_token(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(out, "{b:02x}");
    }
    out
}

/// Write a key/value entry to Cloudflare KV with optional TTL (seconds, minimum 60).
pub async fn put_kv_value(
    http: &reqwest::Client,
    cfg: &ShareConfig,
    key: &str,
    value: &str,
    ttl_secs: Option<u64>,
) -> bool {
    let Some((url, token)) = build_kv_url(cfg, key, ttl_secs) else {
        return false;
    };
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
            eprintln!("[canvas-server] KV PUT failed for {key} ({status}): {body}");
            false
        }
        Err(err) => {
            eprintln!("[canvas-server] KV PUT request error for {key}: {err}");
            false
        }
    }
}

/// Delete a key from Cloudflare KV (treats 404 as already deleted).
pub async fn delete_kv_value(http: &reqwest::Client, cfg: &ShareConfig, key: &str) -> bool {
    let Some((url, token)) = build_kv_url(cfg, key, None) else {
        return false;
    };
    match http.delete(&url).bearer_auth(token).send().await {
        Ok(resp)
            if resp.status().is_success() || resp.status() == reqwest::StatusCode::NOT_FOUND =>
        {
            true
        }
        Ok(resp) => {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            eprintln!("[canvas-server] KV DELETE failed for {key} ({status}): {body}");
            false
        }
        Err(err) => {
            eprintln!("[canvas-server] KV DELETE request error for {key}: {err}");
            false
        }
    }
}

/// Sync board deletion revocations to Cloudflare KV (`board_epoch:<id>` + deleting `tok:<hash>`).
pub async fn sync_deleted_board_kv(
    http: &reqwest::Client,
    cfg: &ShareConfig,
    board_id: &str,
    token_hashes: &[String],
) {
    let now = crate::share::now_unix_secs();
    let kv_key = format!("board_epoch:{board_id}");
    let _ = put_kv_value(http, cfg, &kv_key, &now.to_string(), None).await;
    for hash in token_hashes {
        let tok_key = format!("{KV_TOKEN_KEY_PREFIX}{hash}");
        let _ = delete_kv_value(http, cfg, &tok_key).await;
    }
}

fn build_kv_url<'a>(
    cfg: &'a ShareConfig,
    key: &str,
    ttl_secs: Option<u64>,
) -> Option<(String, &'a str)> {
    let (account_id, ns_id, token) = (
        cfg.kv_account_id.as_deref()?,
        cfg.kv_namespace_id.as_deref()?,
        cfg.kv_api_token.as_deref()?,
    );
    let encoded_key = percent_encode_kv_key(key);
    let mut url = format!(
        "https://api.cloudflare.com/client/v4/accounts/{account_id}/storage/kv/namespaces/{ns_id}/values/{encoded_key}"
    );
    if let Some(ttl) = ttl_secs {
        let _ = write!(url, "?expiration_ttl={}", ttl.max(60));
    }
    Some((url, token))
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
