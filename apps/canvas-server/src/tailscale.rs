//! Tailscale `LocalAPI` `WhoIs` device identity resolver over `/run/tailscale/tailscaled.sock`.
//! Resolves once per HTTP/WS upgrade with a 30s in-memory IP cache and fails open cleanly
//! if `tailscaled.sock` is absent or slow.

use axum::http::HeaderMap;
use serde::Deserialize;
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::Mutex;

pub const DEFAULT_TAILSCALE_SOCKET: &str = "/run/tailscale/tailscaled.sock";
const CACHE_TTL: Duration = Duration::from_secs(30);
const MAX_CACHE_ENTRIES: usize = 256;
const WHOIS_TIMEOUT: Duration = Duration::from_millis(500);
const MAX_RESPONSE_BYTES: u64 = 64 * 1024;

/// Verified Tailscale peer identity from `LocalAPI` `WhoIs` (or local machine fallback).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TailscalePeer {
    pub device_name: String,
    pub stable_id: String,
    pub login_name: Option<String>,
}

#[derive(Debug, Clone)]
struct CacheEntry {
    inserted_at: Instant,
    peer: Option<TailscalePeer>,
}

/// Cached Tailscale `LocalAPI` `WhoIs` resolver safe to share across Axum handlers.
#[derive(Debug, Clone)]
pub struct TailscaleResolver {
    socket_path: PathBuf,
    local_hostname: Option<String>,
    cache: Arc<Mutex<HashMap<IpAddr, CacheEntry>>>,
}

impl Default for TailscaleResolver {
    fn default() -> Self {
        Self::new()
    }
}

impl TailscaleResolver {
    #[must_use]
    pub fn new() -> Self {
        let socket_path = std::env::var("TAILSCALE_SOCKET")
            .ok()
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
            .map_or_else(|| PathBuf::from(DEFAULT_TAILSCALE_SOCKET), PathBuf::from);
        Self::with_config(socket_path, read_local_hostname())
    }

    #[must_use]
    pub fn with_config(socket_path: PathBuf, local_hostname: Option<String>) -> Self {
        Self {
            socket_path,
            local_hostname: local_hostname.and_then(|h| normalize_device_name(&h)),
            cache: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Resolve a connecting peer's canonical Tailscale device name from TCP `remote_addr` + headers.
    pub async fn resolve_request(
        &self,
        remote_addr: SocketAddr,
        headers: &HeaderMap,
    ) -> Option<TailscalePeer> {
        if has_header(headers, "tailscale-funnel-request") {
            return None;
        }
        let remote_ip = normalize_ip(remote_addr.ip());
        if remote_ip.is_loopback() {
            let Some(forwarded) = first_forwarded_ip(headers) else {
                return self.local_peer();
            };
            if forwarded.is_loopback() {
                return self.local_peer();
            }
            return self.resolve_ip(forwarded).await;
        }
        self.resolve_ip(remote_ip).await
    }

    /// Look up `ip` via cached `LocalAPI` `WhoIs` with a 30s TTL and 500ms timeout.
    pub async fn resolve_ip(&self, ip: IpAddr) -> Option<TailscalePeer> {
        let normalized = normalize_ip(ip);
        if let Some(cached) = self.cached_lookup(normalized).await {
            return cached;
        }
        let fetched = tokio::time::timeout(
            WHOIS_TIMEOUT,
            query_whois_unix(&self.socket_path, normalized),
        )
        .await
        .ok()
        .flatten();
        self.store_cache(normalized, fetched.clone()).await;
        fetched
    }

    fn local_peer(&self) -> Option<TailscalePeer> {
        self.local_hostname
            .clone()
            .map(|device_name| TailscalePeer {
                device_name,
                stable_id: String::new(),
                login_name: None,
            })
    }

    async fn cached_lookup(&self, ip: IpAddr) -> Option<Option<TailscalePeer>> {
        let cache = self.cache.lock().await;
        let entry = cache.get(&ip)?;
        if entry.inserted_at.elapsed() < CACHE_TTL {
            Some(entry.peer.clone())
        } else {
            None
        }
    }

    async fn store_cache(&self, ip: IpAddr, peer: Option<TailscalePeer>) {
        let mut cache = self.cache.lock().await;
        if cache.len() >= MAX_CACHE_ENTRIES {
            cache.retain(|_, v| v.inserted_at.elapsed() < CACHE_TTL);
            if cache.len() >= MAX_CACHE_ENTRIES {
                cache.clear();
            }
        }
        cache.insert(
            ip,
            CacheEntry {
                inserted_at: Instant::now(),
                peer,
            },
        );
    }
}

#[derive(Debug, Deserialize)]
struct WhoIsResponse {
    #[serde(rename = "Node")]
    node: Option<WhoIsNode>,
    #[serde(rename = "UserProfile")]
    user_profile: Option<WhoIsUserProfile>,
}

#[derive(Debug, Deserialize)]
struct WhoIsNode {
    #[serde(rename = "ComputedName")]
    computed_name: Option<String>,
    #[serde(rename = "StableID")]
    stable_id: Option<String>,
    #[serde(rename = "Hostinfo")]
    hostinfo: Option<WhoIsHostinfo>,
}

#[derive(Debug, Deserialize)]
struct WhoIsHostinfo {
    #[serde(rename = "Hostname")]
    hostname: Option<String>,
}

#[derive(Debug, Deserialize)]
struct WhoIsUserProfile {
    #[serde(rename = "LoginName")]
    login_name: Option<String>,
}

fn has_header(headers: &HeaderMap, name: &str) -> bool {
    headers.contains_key(name)
}

fn normalize_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V4(_) => ip,
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map_or(ip, IpAddr::V4),
    }
}

fn first_forwarded_ip(headers: &HeaderMap) -> Option<IpAddr> {
    let raw = headers.get("x-forwarded-for")?.to_str().ok()?;
    let first = raw.split(',').next()?.trim();
    if first.is_empty() {
        return None;
    }
    first.parse::<IpAddr>().ok().map(normalize_ip)
}

fn normalize_device_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('.');
    let short = trimmed.split('.').next()?.trim();
    if short.is_empty() {
        None
    } else {
        Some(short.to_owned())
    }
}

fn read_local_hostname() -> Option<String> {
    let raw = std::fs::read_to_string("/etc/hostname")
        .ok()
        .or_else(|| std::env::var("HOSTNAME").ok())?;
    normalize_device_name(&raw)
}

fn encode_whois_addr(ip: IpAddr) -> String {
    let formatted = SocketAddr::new(ip, 0).to_string();
    let mut out = String::with_capacity(formatted.len() + 12);
    for ch in formatted.chars() {
        match ch {
            ':' => out.push_str("%3A"),
            '[' => out.push_str("%5B"),
            ']' => out.push_str("%5D"),
            other => out.push(other),
        }
    }
    out
}

async fn query_whois_unix(socket_path: &Path, ip: IpAddr) -> Option<TailscalePeer> {
    let mut stream = UnixStream::connect(socket_path).await.ok()?;
    let addr = encode_whois_addr(ip);
    let req = format!(
        "GET /localapi/v0/whois?addr={addr} HTTP/1.1\r\nHost: local-tailscaled.sock\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).await.ok()?;
    let mut buf = Vec::with_capacity(2048);
    stream
        .take(MAX_RESPONSE_BYTES)
        .read_to_end(&mut buf)
        .await
        .ok()?;
    parse_whois_http_response(&buf)
}

fn parse_whois_http_response(raw: &[u8]) -> Option<TailscalePeer> {
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n")?;
    let head = std::str::from_utf8(raw.get(..split)?).ok()?;
    let status_line = head.lines().next()?;
    if !status_line.contains(" 200") {
        return None;
    }
    let body_bytes = raw.get(split.checked_add(4)?..)?;
    let is_chunked = head.lines().any(|line| {
        line.to_ascii_lowercase().starts_with("transfer-encoding:")
            && line.to_ascii_lowercase().contains("chunked")
    });
    let decoded;
    let json_bytes = if is_chunked {
        decoded = decode_chunked_body(body_bytes)?;
        decoded.as_slice()
    } else {
        body_bytes
    };
    parse_whois_json(json_bytes)
}

fn decode_chunked_body(mut remaining: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let line_end = remaining.windows(2).position(|w| w == b"\r\n")?;
        let size_str = std::str::from_utf8(remaining.get(..line_end)?)
            .ok()?
            .split(';')
            .next()?
            .trim();
        let size = usize::from_str_radix(size_str, 16).ok()?;
        remaining = remaining.get(line_end.checked_add(2)?..)?;
        if size == 0 {
            return Some(out);
        }
        let chunk = remaining.get(..size)?;
        out.extend_from_slice(chunk);
        remaining = remaining.get(size.checked_add(2)?..)?;
    }
}

fn parse_whois_json(body: &[u8]) -> Option<TailscalePeer> {
    let parsed: WhoIsResponse = serde_json::from_slice(body).ok()?;
    let node = parsed.node?;
    let device_name = node
        .computed_name
        .as_deref()
        .and_then(normalize_device_name)
        .or_else(|| {
            node.hostinfo
                .as_ref()
                .and_then(|h| h.hostname.as_deref())
                .and_then(normalize_device_name)
        })?;
    let stable_id = node
        .stable_id
        .map(|s| s.trim().to_owned())
        .unwrap_or_default();
    let login_name = parsed
        .user_profile
        .and_then(|u| u.login_name)
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    Some(TailscalePeer {
        device_name,
        stable_id,
        login_name,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::net::UnixListener;

    fn temp_sock_path(label: &str) -> PathBuf {
        use std::fmt::Write as _;
        let mut bytes = [0u8; 6];
        let _ = getrandom::fill(&mut bytes);
        let mut hex = String::with_capacity(12);
        for b in bytes {
            let _ = write!(hex, "{b:02x}");
        }
        std::env::temp_dir().join(format!("canvas-ts-{label}-{hex}.sock"))
    }

    fn spawn_mock_whois(
        path: &Path,
        body: &'static str,
        hits: Arc<AtomicUsize>,
    ) -> tokio::task::JoinHandle<()> {
        let listener = UnixListener::bind(path).unwrap();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                hits.fetch_add(1, Ordering::SeqCst);
                let mut req_buf = [0u8; 1024];
                let _ = stream.read(&mut req_buf).await;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        })
    }

    #[tokio::test]
    async fn resolves_loopback_forwarded_ip_via_mock_socket_and_caches() {
        let sock = temp_sock_path("cache");
        let hits = Arc::new(AtomicUsize::new(0));
        let json = r#"{"Node":{"ComputedName":"muon.tailnet.ts.net.","StableID":"nMuOn123","Hostinfo":{"Hostname":"iPad"}},"UserProfile":{"LoginName":"user@github"}}"#;
        let srv = spawn_mock_whois(&sock, json, Arc::clone(&hits));

        let resolver = TailscaleResolver::with_config(sock.clone(), Some("neutron".to_owned()));
        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-for", "100.64.0.12, 127.0.0.1".parse().unwrap());
        let remote: SocketAddr = "127.0.0.1:41234".parse().unwrap();

        let first = resolver.resolve_request(remote, &headers).await.unwrap();
        assert_eq!(first.device_name, "muon");
        assert_eq!(first.stable_id, "nMuOn123");
        assert_eq!(first.login_name.as_deref(), Some("user@github"));
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // Second request for the same IP hits the 30s cache without dialing the socket.
        let second = resolver.resolve_request(remote, &headers).await.unwrap();
        assert_eq!(second, first);
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        srv.abort();
        let _ = std::fs::remove_file(&sock);
    }

    #[tokio::test]
    async fn ignores_spoofed_xff_on_non_loopback_peer_and_rejects_funnel() {
        let sock = temp_sock_path("spoof");
        let seen_req = Arc::new(Mutex::new(String::new()));
        let seen_clone = Arc::clone(&seen_req);
        let listener = UnixListener::bind(&sock).unwrap();
        let srv = tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut req_buf = [0u8; 1024];
                let n = stream.read(&mut req_buf).await.unwrap_or(0);
                *seen_clone.lock().await = String::from_utf8_lossy(&req_buf[..n]).into_owned();
                let body = r#"{"Node":{"Hostinfo":{"Hostname":"photon.local"},"StableID":"nPh1"}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            }
        });

        let resolver = TailscaleResolver::with_config(sock.clone(), Some("neutron".to_owned()));
        let mut spoof = HeaderMap::new();
        spoof.insert("x-forwarded-for", "100.64.0.99".parse().unwrap());
        let peer = resolver
            .resolve_request("100.64.0.7:5555".parse().unwrap(), &spoof)
            .await
            .unwrap();
        assert_eq!(peer.device_name, "photon");
        let captured = seen_req.lock().await.clone();
        assert!(
            captured.contains("addr=100.64.0.7%3A0"),
            "expected remote_addr IP, got: {captured}"
        );

        // Funnel header always returns None even from loopback + XFF.
        let mut funnel = HeaderMap::new();
        funnel.insert("x-forwarded-for", "100.64.0.7".parse().unwrap());
        funnel.insert("tailscale-funnel-request", "?1".parse().unwrap());
        assert_eq!(
            resolver
                .resolve_request("127.0.0.1:4444".parse().unwrap(), &funnel)
                .await,
            None
        );

        srv.abort();
        let _ = std::fs::remove_file(&sock);
    }

    #[tokio::test]
    async fn plain_loopback_uses_local_hostname_and_missing_socket_fails_open() {
        let missing = temp_sock_path("missing");
        let resolver = TailscaleResolver::with_config(missing, Some("neutron.local".to_owned()));
        let empty = HeaderMap::new();

        // Plain loopback without XFF resolves to local hostname without touching socket.
        let local = resolver
            .resolve_request("127.0.0.1:5000".parse().unwrap(), &empty)
            .await
            .unwrap();
        assert_eq!(local.device_name, "neutron");

        // Missing socket for a real tailnet IP fails open cleanly (None).
        let remote = resolver
            .resolve_request("100.88.1.2:5000".parse().unwrap(), &empty)
            .await;
        assert_eq!(remote, None);
    }
}
