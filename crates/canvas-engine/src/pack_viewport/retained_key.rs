//! Deterministic cache key & hash builders for `RetainedSceneState`.

use super::cache::Fnv1aHasher;
use crate::frame::FrameInput;
use crate::pack_media::MediaAssetStatus;
use crate::presence::PeerTracker;
use crate::state::{InlineEditState, ToolState};
use canvas_schema::NodeId;
use canvas_sync::TextCrdt;
use core::hash::{Hash, Hasher};
use std::collections::{BTreeSet, HashMap};

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct StaticSceneKey {
    pub(crate) board_id: String,
    pub(crate) doc_rev: u64,
    doc_len: usize,
    pub(crate) text_rev: u64,
    pub(crate) font_gen: u64,
    pub(crate) slug_epoch: u64,
    ink_lod_tier: u8,
    pub(crate) dpr_bits: u64,
    pub(crate) is_dark: bool,
    pub(crate) html_in_canvas_enabled: bool,
    pub(crate) editing_id: Option<NodeId>,
    pub(crate) interacting_widget: Option<NodeId>,
    inline_edit: InlineEditState,
    pub(crate) selection_hash: u64,
    pub(crate) paused_widgets_hash: u64,
    media_error_statuses_hash: u64,
    pub(crate) favicons_epoch: u64,
    pub(crate) dimmed_hash: u64,
    excluded_hash: u64,
    excluded_len: usize,
}

impl StaticSceneKey {
    /// Compute the static-scene cache key and `(all_media_statuses_hash)` for this frame.
    pub(crate) fn compute<T: TextCrdt>(
        input: &FrameInput<'_, T>,
        slug_epoch: u64,
        zoom: f64,
        excluded_ordered: &[NodeId],
    ) -> (Self, u64) {
        let editing_id = match input.tool {
            ToolState::EditingText { node_id, .. } => Some(node_id.clone()),
            _ => None,
        };
        let interacting_widget = match input.tool {
            ToolState::InteractingWidget { node_id } => Some(node_id.clone()),
            _ => None,
        };
        let font_gen = input.layout.map_or(0, |(_, g)| g);
        let dpr = if input.dpr.is_finite() && input.dpr > 0.0 {
            input.dpr
        } else {
            1.0
        };
        let (media_error_statuses_hash, all_media_hash) = hash_media_statuses(input.media_statuses);
        let key = Self {
            board_id: input.doc.id.0.clone(),
            doc_rev: input.doc.revision,
            doc_len: input.doc.nodes.len(),
            text_rev: input.text.text_revision(),
            font_gen,
            slug_epoch,
            ink_lod_tier: crate::ink::InkLodTier::from_zoom(zoom) as u8,
            dpr_bits: dpr.to_bits(),
            is_dark: input.is_dark,
            html_in_canvas_enabled: input.html_in_canvas_enabled,
            editing_id,
            interacting_widget,
            inline_edit: input.inline_edit.clone(),
            selection_hash: hash_node_id_set(input.selection),
            paused_widgets_hash: hash_node_id_set(input.paused_widgets),
            media_error_statuses_hash,
            favicons_epoch: input.favicons.epoch(),
            dimmed_hash: hash_dimmed_ids(input.tool, input.peers),
            excluded_hash: hash_node_id_slice(excluded_ordered),
            excluded_len: excluded_ordered.len(),
        };
        (key, all_media_hash)
    }

    /// True when every non-document key field matches `other` (eligible for O(1) append-only commit).
    pub(crate) fn matches_ignoring_doc(&self, other: &Self) -> bool {
        let mut copy = self.clone();
        copy.doc_rev = other.doc_rev;
        copy.doc_len = other.doc_len;
        copy == *other
    }
}

fn hash_node_id_set(set: &BTreeSet<NodeId>) -> u64 {
    let mut h = Fnv1aHasher::new();
    set.len().hash(&mut h);
    for id in set {
        id.0.hash(&mut h);
    }
    h.finish()
}

fn hash_node_id_slice(ids: &[NodeId]) -> u64 {
    let mut h = Fnv1aHasher::new();
    ids.len().hash(&mut h);
    for id in ids {
        id.0.hash(&mut h);
    }
    h.finish()
}

fn hash_dimmed_ids(tool: &ToolState, peers: &PeerTracker) -> u64 {
    let mut acc = 0_u64;
    let mut count = 0_u64;
    if let ToolState::Erasing(e) = tool {
        for id in &e.pending_removals {
            let mut h = Fnv1aHasher::new();
            id.0.hash(&mut h);
            acc ^= h.finish().rotate_left(11);
            count = count.saturating_add(1);
        }
    }
    peers.for_each_dimmed_id(|id| {
        let mut h = Fnv1aHasher::new();
        id.0.hash(&mut h);
        acc ^= h.finish().rotate_left(17);
        count = count.saturating_add(1);
    });
    acc ^ count.wrapping_mul(0x9e37_79b9_7f4a_7c15)
}

/// Returns `(error_only_hash, all_statuses_hash)` in a single pass.
/// Only `Missing`/`Error` statuses alter static fallback labels; `Loading <-> Loaded` patches quad bits in place.
fn hash_media_statuses(map: &HashMap<(String, Option<u32>), MediaAssetStatus>) -> (u64, u64) {
    let mut all_acc = (map.len() as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    let mut err_acc = 0_u64;
    let mut err_count = 0_u64;
    for ((sha, page), status) in map {
        let mut h = Fnv1aHasher::new();
        sha.hash(&mut h);
        page.hash(&mut h);
        status.as_u32().hash(&mut h);
        let mixed = h.finish().rotate_left(7);
        all_acc ^= mixed;
        if matches!(status, MediaAssetStatus::Missing | MediaAssetStatus::Error) {
            err_acc ^= mixed;
            err_count = err_count.saturating_add(1);
        }
    }
    (
        err_acc ^ err_count.wrapping_mul(0x9e37_79b9_7f4a_7c15),
        all_acc,
    )
}
