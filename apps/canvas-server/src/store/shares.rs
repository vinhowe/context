use super::{BoardStore, ShareLinkRecord};
use rusqlite::{OptionalExtension, params};

impl BoardStore {
    /// Record metadata for a newly minted share link.
    ///
    /// # Errors
    /// Returns an error string if `SQLite` write fails.
    pub fn insert_share_link(&self, record: &ShareLinkRecord) -> Result<(), String> {
        let iat = i64::try_from(record.iat).unwrap_or(i64::MAX);
        let exp = i64::try_from(record.exp).unwrap_or(i64::MAX);
        let mcp = i64::from(record.mcp);
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        conn.execute(
            "INSERT INTO share_links (jti, board_id, role, mcp, nickname, iat, exp, revoked_at, token_hash, share_url)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?9)",
            params![
                &record.jti,
                &record.board_id,
                &record.role,
                mcp,
                &record.nickname,
                iat,
                exp,
                &record.token_hash,
                &record.url
            ],
        )
        .map(|_| ())
        .map_err(|e| format!("sqlite insert share link: {e}"))
    }

    /// List active (unrevoked, unexpired) share links for a board, newest first.
    #[must_use]
    pub fn list_active_share_links(&self, board_id: &str, now_secs: u64) -> Vec<ShareLinkRecord> {
        let now_i64 = i64::try_from(now_secs).unwrap_or(i64::MAX);
        let Ok(conn) = self.conn.lock() else {
            return Vec::new();
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT jti, board_id, role, mcp, nickname, iat, exp, revoked_at, token_hash, share_url
             FROM share_links
             WHERE board_id = ?1 AND revoked_at IS NULL AND exp > ?2
             ORDER BY iat DESC",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![board_id, now_i64], parse_share_row) else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    /// Mark a single share link as revoked, returning its metadata if it existed.
    ///
    /// # Errors
    /// Returns an error string if the database update fails.
    pub fn revoke_share_link(
        &self,
        jti: &str,
        now_secs: u64,
    ) -> Result<Option<ShareLinkRecord>, String> {
        let now_i64 = i64::try_from(now_secs).unwrap_or(i64::MAX);
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        let existing = conn
            .query_row(
                "SELECT jti, board_id, role, mcp, nickname, iat, exp, revoked_at, token_hash, share_url
                 FROM share_links WHERE jti = ?1",
                params![jti],
                parse_share_row,
            )
            .optional()
            .map_err(|e| format!("sqlite query share link: {e}"))?;
        if existing.is_some() {
            conn.execute(
                "UPDATE share_links SET revoked_at = COALESCE(revoked_at, ?1), share_url = NULL WHERE jti = ?2",
                params![now_i64, jti],
            )
            .map_err(|e| format!("sqlite revoke share link: {e}"))?;
        }
        Ok(existing)
    }

    /// Collect `token_hash` values for active (unrevoked) share links on `board_id`.
    #[must_use]
    pub fn list_active_board_token_hashes(&self, board_id: &str) -> Vec<String> {
        let Ok(conn) = self.conn.lock() else {
            return Vec::new();
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT token_hash FROM share_links
             WHERE board_id = ?1 AND revoked_at IS NULL AND token_hash IS NOT NULL",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![board_id], |r| r.get::<_, String>(0)) else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    /// Mark all active share links for `board_id` as revoked, returning how many were updated.
    ///
    /// # Errors
    /// Returns an error string if the database update fails.
    pub fn revoke_all_board_share_links(
        &self,
        board_id: &str,
        now_secs: u64,
    ) -> Result<usize, String> {
        let now_i64 = i64::try_from(now_secs).unwrap_or(i64::MAX);
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        conn.execute(
            "UPDATE share_links SET revoked_at = ?1, share_url = NULL WHERE board_id = ?2 AND revoked_at IS NULL",
            params![now_i64, board_id],
        )
        .map_err(|e| format!("sqlite revoke board share links: {e}"))
    }

    /// Defense-in-depth check: true if `jti` is locally marked revoked in `SQLite`.
    #[must_use]
    pub fn is_share_revoked(&self, jti: &str) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return true;
        };
        let revoked: Option<Option<i64>> = conn
            .query_row(
                "SELECT revoked_at FROM share_links WHERE jti = ?1",
                params![jti],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();
        matches!(revoked, Some(Some(_)))
    }
}

fn parse_share_row(r: &rusqlite::Row<'_>) -> Result<ShareLinkRecord, rusqlite::Error> {
    let mcp: i64 = r.get(3)?;
    let iat: i64 = r.get(5)?;
    let exp: i64 = r.get(6)?;
    let revoked: Option<i64> = r.get(7)?;
    Ok(ShareLinkRecord {
        jti: r.get(0)?,
        board_id: r.get(1)?,
        role: r.get(2)?,
        mcp: mcp != 0,
        nickname: r.get(4)?,
        iat: u64::try_from(iat).unwrap_or(0),
        exp: u64::try_from(exp).unwrap_or(0),
        revoked_at: revoked.and_then(|v| u64::try_from(v).ok()),
        token_hash: r.get(8)?,
        url: r.get(9)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn share_url_round_trips_and_clears_on_revoke() {
        let store = BoardStore::open_in_memory().expect("in-memory store");
        let record = ShareLinkRecord {
            jti: "jti-1".to_owned(),
            board_id: "home".to_owned(),
            role: "edit".to_owned(),
            mcp: true,
            nickname: Some("alice".to_owned()),
            iat: 100,
            exp: 9_999,
            revoked_at: None,
            token_hash: Some("hash-1".to_owned()),
            url: Some("https://share-dev.example.test/s/ctx_s2_test".to_owned()),
        };
        store.insert_share_link(&record).expect("insert");
        let active = store.list_active_share_links("home", 200);
        assert_eq!(active.len(), 1);
        assert_eq!(
            active[0].url.as_deref(),
            Some("https://share-dev.example.test/s/ctx_s2_test")
        );

        let revoked = store.revoke_share_link("jti-1", 300).expect("revoke");
        assert!(revoked.is_some());
        assert!(store.list_active_share_links("home", 300).is_empty());
        let stored_url: Option<String> = store
            .conn
            .lock()
            .expect("lock")
            .query_row(
                "SELECT share_url FROM share_links WHERE jti = 'jti-1'",
                [],
                |r| r.get(0),
            )
            .expect("query");
        assert_eq!(stored_url, None);
    }
}
