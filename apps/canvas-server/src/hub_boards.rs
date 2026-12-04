use super::{BoardHub, BoardRoom, RevokeEvent};
use crate::share::now_unix_secs;
use crate::store::{
    BoardListFilter, BoardMetaPatch, BoardSummary, CreateBoardInput, StoreError, now_unix_ms,
};
use canvas_schema::{BoardId, SyncServerMsg};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::Ordering;

impl BoardHub {
    /// Seed the default board when the store is empty, index `FTS5`, and load its room if present.
    ///
    /// # Errors
    /// Returns an error string if database initialization or `FTS5` indexing fails.
    pub async fn bootstrap_default_board(&self, default_id: &BoardId) -> Result<(), String> {
        self.store
            .ensure_default_board(default_id, "Home", now_unix_ms())?;
        if self.store.board_exists(default_id) {
            self.refresh_fts(default_id).await?;
            let _ = self.room(default_id).await;
        }
        Ok(())
    }

    /// Create a new board, clear any prior deleted tombstone, and index `FTS5`.
    ///
    /// # Errors
    /// Returns `StoreError` if validation fails, parent folder is missing, or ID conflicts.
    pub async fn create_board(&self, input: &CreateBoardInput) -> Result<BoardSummary, StoreError> {
        let mut deleted = self.deleted_boards.lock().await;
        let summary = self.store.create_board(input, now_unix_ms())?;
        deleted.remove(&input.board_id);
        drop(deleted);
        let _ = self.refresh_fts(&input.board_id).await;
        Ok(summary)
    }

    /// Fetch a single board's summary, merging live `server_seq` and `node_count` if active.
    ///
    /// # Errors
    /// Returns `StoreError` if querying `SQLite` fails.
    pub async fn get_board(&self, board_id: &BoardId) -> Result<Option<BoardSummary>, StoreError> {
        if self.is_deleted(board_id).await {
            return Ok(None);
        }
        let Some(mut summary) = self.store.get_board_summary(board_id)? else {
            return Ok(None);
        };
        self.sync_room(board_id, &mut summary, false).await;
        Ok(Some(summary))
    }

    /// Update a board's metadata and refresh its `FTS5` index.
    ///
    /// # Errors
    /// Returns `StoreError` on invalid input, missing target folder, or `SQLite` error.
    pub async fn update_board(
        &self,
        board_id: &BoardId,
        patch: &BoardMetaPatch,
    ) -> Result<Option<BoardSummary>, StoreError> {
        if self.is_deleted(board_id).await {
            return Ok(None);
        }
        let Some(mut s) = self
            .store
            .update_board_meta(board_id, patch, now_unix_ms())?
        else {
            return Ok(None);
        };
        self.sync_room(board_id, &mut s, patch.title.is_some())
            .await;
        let _ = self.refresh_fts(board_id).await;
        Ok(Some(s))
    }

    /// Delete a board, evict its live room, revoke share links, and close connected sockets.
    ///
    /// # Errors
    /// Returns `StoreError::Internal` if deleting from `SQLite` fails.
    pub async fn delete_board(&self, board_id: &BoardId) -> Result<bool, StoreError> {
        let existing_room = {
            let mut deleted = self.deleted_boards.lock().await;
            let mut rooms = self.rooms.lock().await;
            let room = rooms.remove(board_id);
            if room.is_none() && !self.store.board_exists(board_id) {
                return Ok(false);
            }
            deleted.insert(board_id.clone());
            if let Some(r) = &room {
                r.deleted.store(true, Ordering::Release);
            }
            room
        };
        drop(existing_room);
        let _ = self
            .store
            .revoke_all_board_share_links(&board_id.0, now_unix_secs());
        self.broadcast_revoke(RevokeEvent::BoardDeleted(board_id.clone()));
        self.store
            .delete_board(board_id)
            .map_err(StoreError::Internal)
    }

    /// Re-project `board_id`'s canonical `SemanticTree` and update its `SQLite` `FTS5` index.
    ///
    /// # Errors
    /// Returns an error string if re-indexing `board_id` in `SQLite` fails.
    pub async fn refresh_fts(&self, board_id: &BoardId) -> Result<(), String> {
        if self.is_deleted(board_id).await {
            return Ok(());
        }
        let existing_room = { self.rooms.lock().await.get(board_id).cloned() };
        if let Some(room) = existing_room {
            let state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return Ok(());
            }
            return self.store.reindex_board_fts(&state);
        }
        if self.store.board_exists(board_id) {
            let state = self.store.load_board(board_id);
            return self.store.reindex_board_fts(&state);
        }
        Ok(())
    }

    /// List persisted boards matching `filter`, updating live `server_seq` and `node_count` from active rooms.
    pub async fn list_boards(&self, filter: &BoardListFilter) -> Vec<BoardSummary> {
        let mut summaries = self.store.list_persisted_boards(filter);
        let active_rooms: BTreeMap<String, Arc<BoardRoom>> = {
            let rooms = self.rooms.lock().await;
            rooms
                .iter()
                .map(|(id, room)| (id.0.clone(), Arc::clone(room)))
                .collect()
        };
        for summary in &mut summaries {
            if let Some(room) = active_rooms.get(&summary.id) {
                let state = room.state.lock().await;
                summary.server_seq = state.server_seq;
                summary.node_count = state.doc.nodes.len();
            }
        }
        summaries
    }

    async fn sync_room(&self, id: &BoardId, s: &mut BoardSummary, notify: bool) {
        if let Some(room) = self.rooms.lock().await.get(id).cloned() {
            let state = room.state.lock().await;
            (s.server_seq, s.node_count) = (state.server_seq, state.doc.nodes.len());
            drop(state);
            if notify {
                room.broadcast(&SyncServerMsg::BoardMeta {
                    title: s.title.clone(),
                });
            }
        }
    }
}
