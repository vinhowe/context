//! Layer-4 guest header validation for read-only board-scoped media blob access.

use crate::share::validate_guest_claims;
use crate::store::is_valid_resource_id;
use axum::http::{HeaderMap, StatusCode};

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
            if found.is_some() || !is_valid_resource_id(val) {
                return Err(StatusCode::FORBIDDEN);
            }
            found = Some(val);
        }
    }
    Ok(found)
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
    is_revoked: impl FnOnce(&str) -> bool,
) -> Result<String, StatusCode> {
    let claims = validate_guest_claims(headers, expected_secret, now_secs, is_revoked)?;
    if let Some(query_board) = parse_optional_single_board_query(raw_query)?
        && query_board != claims.board_id.0
    {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(claims.board_id.0)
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
