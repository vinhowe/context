//! Layer-4 guest header validation for read-only board-scoped media blob access.

use crate::share::{MIN_SECRET_LEN, ShareRole, constant_time_eq, is_valid_board_id};
use axum::http::{HeaderMap, StatusCode};

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
}

fn parse_optional_single_board_query(raw_query: Option<&str>) -> Result<Option<&str>, StatusCode> {
    let Some(query) = raw_query else {
        return Ok(None);
    };
    let mut found: Option<&str> = None;
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (key, val) = pair.split_once('=').unwrap_or((pair, ""));
        if key == "board" {
            if found.is_some() || !is_valid_board_id(val) {
                return Err(StatusCode::FORBIDDEN);
            }
            found = Some(val);
        }
    }
    Ok(found)
}

fn validate_required_share_headers(
    headers: &HeaderMap,
    now_secs: u64,
    is_revoked: impl Fn(&str) -> bool,
) -> Result<(), StatusCode> {
    let _role = header_str(headers, "x-canvas-role")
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
    Ok(())
}

/// Validate Layer-4 guest headers (plus optional `?board=` query) for read-only blob access.
///
/// # Errors
/// Returns `503` if origin secret is unconfigured, `401` on invalid secret/expired token,
/// `400` on invalid board ID, or `403` on missing/mismatched/revoked guest headers.
pub fn validate_guest_blob_headers(
    headers: &HeaderMap,
    raw_query: Option<&str>,
    expected_secret: Option<&str>,
    now_secs: u64,
    is_revoked: impl Fn(&str) -> bool,
) -> Result<String, StatusCode> {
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
    let board_id = header_str(headers, "x-canvas-board-id").ok_or(StatusCode::FORBIDDEN)?;
    if !is_valid_board_id(board_id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    if let Some(query_board) = parse_optional_single_board_query(raw_query)?
        && query_board != board_id
    {
        return Err(StatusCode::FORBIDDEN);
    }
    validate_required_share_headers(headers, now_secs, is_revoked)?;
    Ok(board_id.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_headers(secret: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert("x-canvas-origin-secret", secret.parse().unwrap());
        h.insert("x-canvas-guest", "1".parse().unwrap());
        h.insert("x-canvas-board-id", "board-a".parse().unwrap());
        h.insert("x-canvas-role", "view".parse().unwrap());
        h.insert("x-canvas-share-exp", "1700003600".parse().unwrap());
        h.insert("x-canvas-share-jti", "jti_ok".parse().unwrap());
        h
    }

    #[test]
    fn guest_blob_header_validation_fails_closed() {
        let secret = "origin-secret-at-least-32-bytes-long!";
        let now = 1_700_000_000;
        let base = || sample_headers(secret);

        assert_eq!(
            validate_guest_blob_headers(&base(), Some("board=board-a"), Some(secret), now, |_| {
                false
            }),
            Ok("board-a".to_owned())
        );
        assert_eq!(
            validate_guest_blob_headers(&base(), None, Some(secret), now, |_| false),
            Ok("board-a".to_owned())
        );
        assert_eq!(
            validate_guest_blob_headers(&base(), None, None, now, |_| false),
            Err(StatusCode::SERVICE_UNAVAILABLE)
        );
        let mut wrong_sec = base();
        wrong_sec.insert("x-canvas-origin-secret", "nope".parse().unwrap());
        assert_eq!(
            validate_guest_blob_headers(&wrong_sec, None, Some(secret), now, |_| false),
            Err(StatusCode::UNAUTHORIZED)
        );
        let mut no_guest = base();
        no_guest.remove("x-canvas-guest");
        assert_eq!(
            validate_guest_blob_headers(&no_guest, None, Some(secret), now, |_| false),
            Err(StatusCode::FORBIDDEN)
        );
        assert_eq!(
            validate_guest_blob_headers(&base(), Some("board=board-b"), Some(secret), now, |_| {
                false
            }),
            Err(StatusCode::FORBIDDEN)
        );
        assert_eq!(
            validate_guest_blob_headers(
                &base(),
                Some("board=board-a&board=board-b"),
                Some(secret),
                now,
                |_| false
            ),
            Err(StatusCode::FORBIDDEN)
        );
        let mut expired = base();
        expired.insert("x-canvas-share-exp", "1700000000".parse().unwrap());
        assert_eq!(
            validate_guest_blob_headers(&expired, None, Some(secret), now, |_| false),
            Err(StatusCode::UNAUTHORIZED)
        );
        let mut revoked = base();
        revoked.insert("x-canvas-share-jti", "jti_revoked".parse().unwrap());
        assert_eq!(
            validate_guest_blob_headers(&revoked, None, Some(secret), now, |j| j == "jti_revoked"),
            Err(StatusCode::FORBIDDEN)
        );
    }

    #[test]
    fn guest_blob_header_requires_role_exp_and_jti() {
        let secret = "origin-secret-at-least-32-bytes-long!";
        let now = 1_700_000_000;
        let base = || sample_headers(secret);

        let mut no_jti = base();
        no_jti.remove("x-canvas-share-jti");
        assert_eq!(
            validate_guest_blob_headers(&no_jti, None, Some(secret), now, |_| false),
            Err(StatusCode::UNAUTHORIZED)
        );
        let mut no_exp = base();
        no_exp.remove("x-canvas-share-exp");
        assert_eq!(
            validate_guest_blob_headers(&no_exp, None, Some(secret), now, |_| false),
            Err(StatusCode::UNAUTHORIZED)
        );
        let mut no_role = base();
        no_role.remove("x-canvas-role");
        assert_eq!(
            validate_guest_blob_headers(&no_role, None, Some(secret), now, |_| false),
            Err(StatusCode::FORBIDDEN)
        );
    }
}
