use super::{
    BoardStore, CreateFolderInput, FolderMetaPatch, FolderRefPatch, FolderSummary, StoreError,
    is_valid_resource_id, normalize_title, to_i64_ms, to_u64_ms,
};
use canvas_schema::FolderId;
use rusqlite::{OptionalExtension, Transaction, params};
use std::collections::BTreeSet;

const MAX_FOLDER_DEPTH: usize = 64;

impl BoardStore {
    /// Create a folder in the workspace index.
    ///
    /// # Errors
    /// Returns `StoreError::Invalid`, `StoreError::NotFound`, `StoreError::Conflict`, or `StoreError::Internal`.
    pub fn create_folder(
        &self,
        input: &CreateFolderInput,
        now_ms: u64,
    ) -> Result<FolderSummary, StoreError> {
        if !is_valid_resource_id(&input.folder_id.0) {
            return Err(StoreError::Invalid("invalid folder_id".to_owned()));
        }
        let name = normalize_title(&input.name)?;
        if input.parent_folder_id.as_ref() == Some(&input.folder_id) {
            return Err(StoreError::Invalid(
                "folder cannot be its own parent".to_owned(),
            ));
        }
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Internal("sqlite mutex poisoned".to_owned()))?;
        let tx = conn
            .transaction()
            .map_err(|e| StoreError::Internal(format!("sqlite tx begin: {e}")))?;
        ensure_folder_exists_if_some(&tx, input.parent_folder_id.as_ref())?;
        if folder_exists_tx(&tx, &input.folder_id.0)? {
            return Err(StoreError::Conflict(format!(
                "folder already exists: {}",
                input.folder_id.0
            )));
        }
        let parent_str = input.parent_folder_id.as_ref().map(|f| f.0.as_str());
        let now_i64 = to_i64_ms(now_ms);
        tx.execute(
            "INSERT INTO folders (folder_id, name, parent_folder_id, sort_order, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![&input.folder_id.0, &name, parent_str, input.sort_order, now_i64],
        )
        .map_err(|e| StoreError::Internal(format!("sqlite insert folder: {e}")))?;
        tx.commit()
            .map_err(|e| StoreError::Internal(format!("sqlite tx commit: {e}")))?;

        Ok(FolderSummary {
            id: input.folder_id.clone(),
            name,
            parent_folder_id: input.parent_folder_id.clone(),
            sort_order: input.sort_order,
            board_count: 0,
            created_at_ms: now_ms,
            updated_at_ms: now_ms,
        })
    }

    /// List all folders ordered by `sort_order`, `name`, `folder_id` with non-archived board counts.
    #[must_use]
    pub fn list_folders(&self) -> Vec<FolderSummary> {
        let Ok(conn) = self.conn.lock() else {
            return Vec::new();
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT f.folder_id, f.name, f.parent_folder_id, f.sort_order,
                    COUNT(b.board_id) AS board_count,
                    f.created_at_ms, f.updated_at_ms
             FROM folders f
             LEFT JOIN boards b
               ON b.parent_folder_id = f.folder_id AND b.archived = 0
             GROUP BY f.folder_id
             ORDER BY f.sort_order ASC, f.name ASC, f.folder_id ASC",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map([], parse_folder_summary_row) else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    /// Update folder metadata (`name`, `parent_folder_id`, `sort_order`), rejecting parent cycles.
    ///
    /// # Errors
    /// Returns `StoreError::Invalid` on bad name or folder cycle, `StoreError::NotFound` if the
    /// target parent folder is missing, or `StoreError::Internal` on `SQLite` errors.
    pub fn update_folder_meta(
        &self,
        folder_id: &FolderId,
        patch: &FolderMetaPatch,
        now_ms: u64,
    ) -> Result<Option<FolderSummary>, StoreError> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Internal("sqlite mutex poisoned".to_owned()))?;
        let tx = conn
            .transaction()
            .map_err(|e| StoreError::Internal(format!("sqlite tx begin: {e}")))?;

        let Some(mut current) = get_folder_summary_tx(&tx, &folder_id.0)? else {
            return Ok(None);
        };
        apply_folder_patch_fields(&tx, folder_id, &mut current, patch)?;
        current.updated_at_ms = now_ms;

        let parent_str = current.parent_folder_id.as_ref().map(|f| f.0.as_str());
        tx.execute(
            "UPDATE folders
             SET name = ?1, parent_folder_id = ?2, sort_order = ?3, updated_at_ms = ?4
             WHERE folder_id = ?5",
            params![
                &current.name,
                parent_str,
                current.sort_order,
                to_i64_ms(now_ms),
                &folder_id.0,
            ],
        )
        .map_err(|e| StoreError::Internal(format!("sqlite update folder: {e}")))?;
        tx.commit()
            .map_err(|e| StoreError::Internal(format!("sqlite tx commit: {e}")))?;

        Ok(Some(current))
    }

    /// Delete a folder and atomically reparent its child boards and subfolders to its parent (or `NULL`).
    ///
    /// # Errors
    /// Returns `StoreError::Internal` if the `SQLite` transaction fails.
    pub fn delete_folder(&self, folder_id: &FolderId, now_ms: u64) -> Result<bool, StoreError> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Internal("sqlite mutex poisoned".to_owned()))?;
        let tx = conn
            .transaction()
            .map_err(|e| StoreError::Internal(format!("sqlite tx begin: {e}")))?;

        let parent: Option<Option<String>> = tx
            .query_row(
                "SELECT parent_folder_id FROM folders WHERE folder_id = ?1",
                params![&folder_id.0],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| StoreError::Internal(format!("sqlite lookup folder: {e}")))?;
        let Some(grandparent) = parent else {
            return Ok(false);
        };
        let now_i64 = to_i64_ms(now_ms);
        tx.execute(
            "UPDATE boards SET parent_folder_id = ?1, updated_at_ms = ?2 WHERE parent_folder_id = ?3",
            params![grandparent.as_deref(), now_i64, &folder_id.0],
        )
        .map_err(|e| StoreError::Internal(format!("sqlite reparent boards: {e}")))?;
        tx.execute(
            "UPDATE folders SET parent_folder_id = ?1, updated_at_ms = ?2 WHERE parent_folder_id = ?3",
            params![grandparent.as_deref(), now_i64, &folder_id.0],
        )
        .map_err(|e| StoreError::Internal(format!("sqlite reparent folders: {e}")))?;
        tx.execute(
            "DELETE FROM folders WHERE folder_id = ?1",
            params![&folder_id.0],
        )
        .map_err(|e| StoreError::Internal(format!("sqlite delete folder: {e}")))?;
        tx.commit()
            .map_err(|e| StoreError::Internal(format!("sqlite tx commit: {e}")))?;
        Ok(true)
    }
}

pub(super) fn ensure_folder_exists_if_some(
    tx: &Transaction<'_>,
    folder_id: Option<&FolderId>,
) -> Result<(), StoreError> {
    let Some(fid) = folder_id else {
        return Ok(());
    };
    if !is_valid_resource_id(&fid.0) {
        return Err(StoreError::Invalid("invalid parent_folder_id".to_owned()));
    }
    if !folder_exists_tx(tx, &fid.0)? {
        return Err(StoreError::NotFound(format!(
            "parent folder not found: {}",
            fid.0
        )));
    }
    Ok(())
}

fn folder_exists_tx(tx: &Transaction<'_>, folder_id: &str) -> Result<bool, StoreError> {
    tx.query_row(
        "SELECT 1 FROM folders WHERE folder_id = ?1",
        params![folder_id],
        |r| r.get::<_, i64>(0),
    )
    .optional()
    .map(|opt| opt.is_some())
    .map_err(|e| StoreError::Internal(format!("sqlite check folder: {e}")))
}

fn get_folder_summary_tx(
    tx: &Transaction<'_>,
    folder_id: &str,
) -> Result<Option<FolderSummary>, StoreError> {
    tx.query_row(
        "SELECT f.folder_id, f.name, f.parent_folder_id, f.sort_order,
                COUNT(b.board_id) AS board_count,
                f.created_at_ms, f.updated_at_ms
         FROM folders f
         LEFT JOIN boards b
           ON b.parent_folder_id = f.folder_id AND b.archived = 0
         WHERE f.folder_id = ?1
         GROUP BY f.folder_id",
        params![folder_id],
        parse_folder_summary_row,
    )
    .optional()
    .map_err(|e| StoreError::Internal(format!("sqlite get folder: {e}")))
}

fn apply_folder_patch_fields(
    tx: &Transaction<'_>,
    folder_id: &FolderId,
    current: &mut FolderSummary,
    patch: &FolderMetaPatch,
) -> Result<(), StoreError> {
    if let Some(name) = &patch.name {
        current.name = normalize_title(name)?;
    }
    match &patch.parent_folder_id {
        FolderRefPatch::Unchanged => {}
        FolderRefPatch::Clear => current.parent_folder_id = None,
        FolderRefPatch::Set(new_parent) => {
            ensure_folder_exists_if_some(tx, Some(new_parent))?;
            ensure_no_folder_cycle(tx, folder_id, new_parent)?;
            current.parent_folder_id = Some(new_parent.clone());
        }
    }
    if let Some(order) = patch.sort_order {
        current.sort_order = order;
    }
    Ok(())
}

fn ensure_no_folder_cycle(
    tx: &Transaction<'_>,
    folder_id: &FolderId,
    candidate_parent: &FolderId,
) -> Result<(), StoreError> {
    if candidate_parent == folder_id {
        return Err(StoreError::Invalid(
            "folder cannot be its own parent".to_owned(),
        ));
    }
    let mut cursor = Some(candidate_parent.0.clone());
    let mut seen = BTreeSet::new();
    for _ in 0..MAX_FOLDER_DEPTH {
        let Some(curr_id) = cursor else {
            return Ok(());
        };
        if curr_id == folder_id.0 {
            return Err(StoreError::Invalid("folder cycle detected".to_owned()));
        }
        if !seen.insert(curr_id.clone()) {
            return Err(StoreError::Invalid("folder cycle detected".to_owned()));
        }
        cursor = tx
            .query_row(
                "SELECT parent_folder_id FROM folders WHERE folder_id = ?1",
                params![curr_id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(|e| StoreError::Internal(format!("sqlite check folder cycle: {e}")))?
            .flatten();
    }
    Err(StoreError::Invalid(
        "folder hierarchy exceeds maximum depth".to_owned(),
    ))
}

fn parse_folder_summary_row(r: &rusqlite::Row<'_>) -> Result<FolderSummary, rusqlite::Error> {
    let id: String = r.get(0)?;
    let name: String = r.get(1)?;
    let parent_folder_id: Option<String> = r.get(2)?;
    let sort_order: i64 = r.get(3)?;
    let board_count: i64 = r.get(4)?;
    let created_ms: i64 = r.get(5)?;
    let updated_ms: i64 = r.get(6)?;
    Ok(FolderSummary {
        id: FolderId(id),
        name,
        parent_folder_id: parent_folder_id.map(FolderId),
        sort_order,
        board_count: usize::try_from(board_count).unwrap_or(0),
        created_at_ms: to_u64_ms(created_ms),
        updated_at_ms: to_u64_ms(updated_ms),
    })
}
