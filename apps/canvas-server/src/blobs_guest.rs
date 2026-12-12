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
    use crate::test_support::{GuestHeadersBuilder, TEST_ORIGIN_SECRET};

    fn sample_builder() -> GuestHeadersBuilder {
        GuestHeadersBuilder::new("board-a")
            .secret(TEST_ORIGIN_SECRET)
            .exp(1_700_003_600)
            .jti("jti_ok")
    }

    #[test]
    fn guest_blob_header_validation_fails_closed() {
        let secret = TEST_ORIGIN_SECRET;
        let now = 1_700_000_000;
        let base = sample_builder().build();

        for q in [Some("board=board-a"), None] {
            assert_eq!(
                validate_guest_blob_headers(&base, q, Some(secret), now, |_| false),
                Ok("board-a".to_owned())
            );
        }

        let cases = [
            (
                base.clone(),
                None,
                None,
                "",
                StatusCode::SERVICE_UNAVAILABLE,
            ),
            (
                sample_builder().secret("nope").build(),
                None,
                Some(secret),
                "",
                StatusCode::UNAUTHORIZED,
            ),
            (
                sample_builder().without("x-canvas-guest").build(),
                None,
                Some(secret),
                "",
                StatusCode::FORBIDDEN,
            ),
            (
                base.clone(),
                Some("board=board-b"),
                Some(secret),
                "",
                StatusCode::FORBIDDEN,
            ),
            (
                base.clone(),
                Some("board=board-a&board=board-b"),
                Some(secret),
                "",
                StatusCode::FORBIDDEN,
            ),
            (
                sample_builder().exp(now).build(),
                None,
                Some(secret),
                "",
                StatusCode::UNAUTHORIZED,
            ),
            (
                sample_builder().jti("jti_revoked").build(),
                None,
                Some(secret),
                "jti_revoked",
                StatusCode::FORBIDDEN,
            ),
        ];
        for (headers, query, exp_secret, revoked_jti, expected) in cases {
            assert_eq!(
                validate_guest_blob_headers(&headers, query, exp_secret, now, |j| j == revoked_jti),
                Err(expected)
            );
        }
    }

    #[test]
    fn guest_blob_header_requires_role_exp_and_jti() {
        let now = 1_700_000_000;
        for (missing, expected) in [
            ("x-canvas-share-jti", StatusCode::UNAUTHORIZED),
            ("x-canvas-share-exp", StatusCode::UNAUTHORIZED),
            ("x-canvas-role", StatusCode::FORBIDDEN),
        ] {
            let h = sample_builder().without(missing).build();
            assert_eq!(
                validate_guest_blob_headers(&h, None, Some(TEST_ORIGIN_SECRET), now, |_| false),
                Err(expected)
            );
        }
    }
}
