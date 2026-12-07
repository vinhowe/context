//! Privacy-preserving, SSRF-guarded site-direct favicon & link metadata endpoints.
//!
//! Fetches directly from the target website (never a third-party icon service), validates every
//! resolved IP against private/loopback/link-local ranges, stores fetched raster icons as normal
//! content-addressed blobs in `/api/blobs/{sha256}`, and caches `host -> sha256` (including a 7-day
//! negative cache) in `SQLite`.

use crate::AppState;
use crate::api::{ApiError, api_err};
use crate::blobs::store_verified_bytes;
use crate::links_html::{extract_png_from_ico, parse_html_head_meta};
use crate::store::now_unix_ms;
use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use canvas_layout::extract_http_host;
use canvas_schema::detect_media_mime;
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::Arc;
use std::time::Duration;

const FETCH_TIMEOUT: Duration = Duration::from_secs(6);
const MAX_HTML_BYTES: usize = 256 * 1024;
const MAX_ICON_BYTES: usize = 512 * 1024;
const MAX_THUMBNAIL_BYTES: usize = 4 * 1024 * 1024;
const NEGATIVE_CACHE_TTL_MS: u64 = 7 * 24 * 60 * 60 * 1000;
const USER_AGENT: &str = "ContextCanvas/1.0 (+https://context.local)";

#[derive(Debug, Deserialize)]
pub struct FaviconQuery {
    pub host: String,
}

#[derive(Debug, Serialize)]
pub struct FaviconResponse {
    pub host: String,
    pub sha256: Option<String>,
    pub mime: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UnfurlRequest {
    pub url: String,
}

#[derive(Debug, Serialize)]
pub struct UnfurlResponse {
    pub url: String,
    pub host: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub provider: Option<String>,
    pub favicon_blob: Option<String>,
    pub favicon_mime: Option<String>,
    pub thumbnail_blob: Option<String>,
    pub thumbnail_mime: Option<String>,
}

/// Owner-only `POST /api/unfurl`: SSRF-safe site-direct metadata, favicon, and `og:image` extractor.
///
/// # Errors
/// Returns `400` if `url` is not a valid public `http(s)` URL.
pub async fn unfurl_link_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<UnfurlRequest>,
) -> Result<Json<UnfurlResponse>, ApiError> {
    let url = req.url.trim().to_owned();
    let raw_host = extract_http_host(&url)
        .ok_or_else(|| api_err(StatusCode::BAD_REQUEST, "invalid http(s) url"))?;
    let host = normalize_public_host(&raw_host)
        .ok_or_else(|| api_err(StatusCode::BAD_REQUEST, "non-public host blocked"))?;

    let meta = fetch_bounded_text(&state, &url, MAX_HTML_BYTES)
        .await
        .map(|html| parse_html_head_meta(&html, &url))
        .unwrap_or_default();

    let (favicon_blob, favicon_mime) = resolve_cached_or_fetched_favicon(&state, &host).await;
    let (thumbnail_blob, thumbnail_mime) = match meta.image_url.as_deref() {
        Some(img_url) => match fetch_bounded_bytes(&state, img_url, MAX_THUMBNAIL_BYTES).await {
            Some(bytes) => match store_raster_image_or_ico(&state, &bytes).await {
                Some((sha, mime)) => (Some(sha), Some(mime)),
                None => (None, None),
            },
            None => (None, None),
        },
        None => (None, None),
    };

    Ok(Json(UnfurlResponse {
        url,
        host,
        title: meta.title,
        description: meta.description,
        provider: meta.provider,
        favicon_blob,
        favicon_mime,
        thumbnail_blob,
        thumbnail_mime,
    }))
}

async fn resolve_cached_or_fetched_favicon(
    state: &AppState,
    host: &str,
) -> (Option<String>, Option<String>) {
    let now = now_unix_ms();
    if let Ok(Some(cached)) = state.store.get_host_favicon(host) {
        if let (Some(sha), Some(mime)) = (&cached.sha256, &cached.mime)
            && state.store.get_blob(sha).ok().flatten().is_some()
        {
            return (Some(sha.clone()), Some(mime.clone()));
        }
        if cached.sha256.is_none()
            && now.saturating_sub(cached.updated_at_ms) < NEGATIVE_CACHE_TTL_MS
        {
            return (None, None);
        }
    }
    let (sha256, mime) = match fetch_and_store_host_favicon(state, host).await {
        Some((s, m)) => (Some(s), Some(m)),
        None => (None, None),
    };
    let _ = state
        .store
        .upsert_host_favicon(host, sha256.as_deref(), mime.as_deref(), now);
    (sha256, mime)
}

/// Owner-only `GET /api/favicon?host=<hostname>`: site-direct favicon lookup cached in `SQLite` + blob store.
///
/// # Errors
/// Returns `400` on invalid/private hostnames or `500` on local store errors.
pub async fn get_favicon_handler(
    Query(query): Query<FaviconQuery>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<FaviconResponse>, ApiError> {
    let host = normalize_public_host(&query.host)
        .ok_or_else(|| api_err(StatusCode::BAD_REQUEST, "invalid public host"))?;
    let now = now_unix_ms();
    if let Ok(Some(cached)) = state.store.get_host_favicon(&host) {
        if let (Some(sha), Some(mime)) = (&cached.sha256, &cached.mime)
            && state.store.get_blob(sha).ok().flatten().is_some()
        {
            return Ok(Json(FaviconResponse {
                host,
                sha256: Some(sha.clone()),
                mime: Some(mime.clone()),
            }));
        }
        if cached.sha256.is_none()
            && now.saturating_sub(cached.updated_at_ms) < NEGATIVE_CACHE_TTL_MS
        {
            return Ok(Json(FaviconResponse {
                host,
                sha256: None,
                mime: None,
            }));
        }
    }

    let fetched = fetch_and_store_host_favicon(&state, &host).await;
    let (sha256, mime) = match fetched {
        Some((sha, mime)) => (Some(sha), Some(mime)),
        None => (None, None),
    };
    let _ = state
        .store
        .upsert_host_favicon(&host, sha256.as_deref(), mime.as_deref(), now);
    Ok(Json(FaviconResponse { host, sha256, mime }))
}

/// Fetch a raster icon directly from `https://<host>` and commit it into the local blob store.
pub(crate) async fn fetch_and_store_host_favicon(
    state: &AppState,
    host: &str,
) -> Option<(String, String)> {
    let base_url = format!("https://{host}/");
    let mut candidates = Vec::new();
    if let Some(html) = fetch_bounded_text(state, &base_url, MAX_HTML_BYTES).await {
        let meta = parse_html_head_meta(&html, &base_url);
        candidates.extend(meta.icon_urls);
    }
    for fallback in [
        format!("https://{host}/apple-touch-icon.png"),
        format!("https://{host}/favicon.png"),
        format!("https://{host}/favicon.ico"),
    ] {
        if !candidates.contains(&fallback) {
            candidates.push(fallback);
        }
    }
    for url in candidates.into_iter().take(6) {
        let Some(raw) = fetch_bounded_bytes(state, &url, MAX_ICON_BYTES).await else {
            continue;
        };
        if let Some(stored) = store_raster_image_or_ico(state, &raw).await {
            return Some(stored);
        }
    }
    None
}

/// Store raw PNG/JPEG/WebP bytes (or an `.ico` containing an embedded PNG) into the blob store.
pub(crate) async fn store_raster_image_or_ico(
    state: &AppState,
    raw: &[u8],
) -> Option<(String, String)> {
    let candidate = if detect_media_mime(raw).is_some_and(|m| m.starts_with("image/")) {
        raw
    } else if let Some(png) = extract_png_from_ico(raw) {
        png
    } else {
        return None;
    };
    store_verified_bytes(state, candidate)
        .await
        .ok()
        .map(|(sha, mime)| (sha, mime.to_owned()))
}

/// Validate that `raw` is a public ASCII DNS hostname (no loopback/private/local suffix or IP literal).
#[must_use]
pub fn normalize_public_host(raw: &str) -> Option<String> {
    let host = extract_http_host(&format!("https://{}", raw.trim()))?;
    if host.parse::<IpAddr>().is_ok()
        || host == "localhost"
        || [".localhost", ".local", ".internal", ".ts.net"]
            .iter()
            .any(|suffix| host.ends_with(suffix))
    {
        return None;
    }
    Some(host)
}

/// SSRF guard: verify `url` uses `http(s)` on a public hostname whose DNS records are all public IPs.
pub(crate) async fn verify_public_http_url(url: &str) -> Option<String> {
    let host = extract_http_host(url)?;
    let pub_host = normalize_public_host(&host)?;
    let addrs = tokio::time::timeout(
        Duration::from_secs(3),
        tokio::net::lookup_host((pub_host.as_str(), 443)),
    )
    .await
    .ok()?
    .ok()?;
    let mut saw_any = false;
    for sa in addrs {
        saw_any = true;
        if !is_public_ip(sa.ip()) {
            return None;
        }
    }
    saw_any.then(|| url.trim().to_owned())
}

#[must_use]
pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => is_public_v6(v6),
    }
}

fn is_public_v4(v4: Ipv4Addr) -> bool {
    let o = v4.octets();
    !(v4.is_private()
        || v4.is_loopback()
        || v4.is_link_local()
        || v4.is_broadcast()
        || v4.is_documentation()
        || v4.is_unspecified()
        || v4.is_multicast()
        || o[0] == 0
        || (o[0] == 100 && (64..=127).contains(&o[1]))
        || o[0] >= 240)
}

fn is_public_v6(v6: Ipv6Addr) -> bool {
    if let Some(v4) = v6.to_ipv4_mapped() {
        return is_public_v4(v4);
    }
    let seg0 = v6.segments()[0];
    !(v6.is_loopback()
        || v6.is_unspecified()
        || v6.is_multicast()
        || (seg0 & 0xfe00) == 0xfc00
        || (seg0 & 0xffc0) == 0xfe80)
}

pub(crate) async fn fetch_bounded_text(
    state: &AppState,
    url: &str,
    max_bytes: usize,
) -> Option<String> {
    let bytes = fetch_bounded_bytes(state, url, max_bytes).await?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

pub(crate) async fn fetch_bounded_bytes(
    state: &AppState,
    url: &str,
    max_bytes: usize,
) -> Option<Vec<u8>> {
    let safe_url = verify_public_http_url(url).await?;
    let mut resp = state
        .http_client
        .get(&safe_url)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .timeout(FETCH_TIMEOUT)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    // Re-check final redirected URL against SSRF guard.
    verify_public_http_url(resp.url().as_str()).await?;
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.ok()? {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            let rem = max_bytes.saturating_sub(buf.len());
            if let Some(head) = chunk.get(..rem) {
                buf.extend_from_slice(head);
            }
            break;
        }
        buf.extend_from_slice(&chunk);
    }
    (!buf.is_empty()).then_some(buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_private_loopback_and_tailnet_hosts() {
        assert_eq!(
            normalize_public_host("github.com"),
            Some("github.com".to_owned())
        );
        assert_eq!(normalize_public_host("127.0.0.1"), None);
        assert_eq!(normalize_public_host("localhost"), None);
        assert_eq!(normalize_public_host("neutron.tail.ts.net"), None);
        assert_eq!(normalize_public_host("printer.local"), None);
        assert!(!is_public_ip(IpAddr::V4(Ipv4Addr::new(100, 64, 0, 1))));
        assert!(!is_public_ip(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 1))));
        assert!(!is_public_ip(IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254))));
        assert!(is_public_ip(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1))));
    }
}
