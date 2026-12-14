use crate::{ClientId, NodeId};
use canvas_math::{Rect, Vec2};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// Maximum UTF-8 byte length for a single comment message body.
pub const MAX_COMMENT_BODY_BYTES: usize = 4096;
/// Maximum number of messages retained in a single comment thread.
pub const MAX_COMMENT_MESSAGES: usize = 200;
/// Maximum UTF-8 byte length for a comment author display name.
pub const MAX_COMMENT_AUTHOR_BYTES: usize = 80;
/// Maximum distinct reaction emojis per comment message.
pub const MAX_COMMENT_REACTION_KEYS: usize = 24;
/// Maximum UTF-8 byte length for a single reaction emoji string.
pub const MAX_COMMENT_REACTION_KEY_BYTES: usize = 32;

/// Spatial attachment for a `FigJam`-style comment pin.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CommentAnchor {
    /// Pinned directly to a world-space coordinate.
    World { pos: Vec2 },
    /// Anchored to a target node at a normalized `(u, v)` offset within its bounds (`0..1`).
    /// Moves automatically as the target node is dragged, resized, or animated.
    Node { node_id: NodeId, offset: Vec2 },
}

impl CommentAnchor {
    /// Return `true` when all coordinates in the anchor are finite.
    #[must_use]
    pub const fn is_finite(&self) -> bool {
        match self {
            Self::World { pos } => pos.x.is_finite() && pos.y.is_finite(),
            Self::Node { offset, .. } => offset.x.is_finite() && offset.y.is_finite(),
        }
    }

    /// Return the target [`NodeId`] if this comment is bound to a node.
    #[must_use]
    pub const fn bound_node_id(&self) -> Option<&NodeId> {
        match self {
            Self::World { .. } => None,
            Self::Node { node_id, .. } => Some(node_id),
        }
    }

    /// Resolve the effective world-space position of the pin given the optional live target node bounds.
    #[must_use]
    pub fn resolve_world_pos(&self, target_bounds: Option<Rect>, fallback: Vec2) -> Vec2 {
        self.resolve_world_pos_rotated(target_bounds, 0.0, fallback)
    }

    /// Resolve the effective world-space position of the pin given the optional live target node
    /// bounds and rotation in radians around the bounds center.
    #[must_use]
    pub fn resolve_world_pos_rotated(
        &self,
        target_bounds: Option<Rect>,
        rotation_rad: f64,
        fallback: Vec2,
    ) -> Vec2 {
        match self {
            Self::World { pos } => {
                if pos.x.is_finite() && pos.y.is_finite() {
                    *pos
                } else {
                    fallback
                }
            }
            Self::Node { offset, .. } => {
                let Some(rect) = target_bounds else {
                    return fallback;
                };
                let u = if offset.x.is_finite() {
                    offset.x.clamp(-0.5, 1.5)
                } else {
                    0.5
                };
                let v = if offset.y.is_finite() {
                    offset.y.clamp(-0.5, 1.5)
                } else {
                    0.5
                };
                let cx = rect.x + rect.width * 0.5;
                let cy = rect.y + rect.height * 0.5;
                let lx = (u - 0.5) * rect.width;
                let ly = (v - 0.5) * rect.height;
                let (x, y) = if rotation_rad.is_finite() && rotation_rad.abs() > 1e-9 {
                    let (sin, cos) = rotation_rad.sin_cos();
                    (cx + lx * cos - ly * sin, cy + lx * sin + ly * cos)
                } else {
                    (cx + lx, cy + ly)
                };
                if x.is_finite() && y.is_finite() {
                    Vec2::new(x, y)
                } else {
                    fallback
                }
            }
        }
    }
}

/// A single message (root post or reply) inside a [`CommentThread`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommentMessage {
    pub id: String,
    pub author_id: ClientId,
    pub author_name: String,
    pub body: String,
    pub created_at_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edited_at_ms: Option<i64>,
    /// Logical monotonic revision incremented on body edit (clock-skew-proof CRDT merge).
    #[serde(default)]
    pub body_rev: u64,
    /// Map of emoji -> sorted unique author `ClientId` strings who reacted.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub reactions: BTreeMap<String, Vec<String>>,
    /// Legacy message-level revision incremented on reaction toggle.
    #[serde(default)]
    pub reactions_rev: u64,
    /// Per-author monotonic reaction revision so concurrent offline reactions from different users
    /// merge cleanly without overwriting each other.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub reaction_revs: BTreeMap<String, u64>,
}

impl CommentMessage {
    /// Validate message structure and length limits.
    #[must_use]
    pub fn is_valid(&self) -> bool {
        !self.id.is_empty()
            && !self.author_id.0.is_empty()
            && self.author_name.len() <= MAX_COMMENT_AUTHOR_BYTES
            && !self.body.trim().is_empty()
            && self.body.len() <= MAX_COMMENT_BODY_BYTES
            && self.reactions.len() <= MAX_COMMENT_REACTION_KEYS
            && self.reactions.iter().all(|(k, v)| {
                !k.is_empty() && k.len() <= MAX_COMMENT_REACTION_KEY_BYTES && !v.is_empty()
            })
    }

    /// Normalize reaction lists to sorted, deduplicated non-empty vectors.
    pub fn normalize_reactions(&mut self) {
        self.reactions.retain(|k, users| {
            if k.is_empty() || k.len() > MAX_COMMENT_REACTION_KEY_BYTES {
                return false;
            }
            users.retain(|u| !u.is_empty());
            users.sort();
            users.dedup();
            !users.is_empty()
        });
    }
}

/// Canonical `FigJam`-style spatial comment thread persisted inside `BoardDoc`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommentThread {
    pub anchor: CommentAnchor,
    /// Monotonic revision incremented when the pin anchor is moved or re-bound.
    #[serde(default)]
    pub anchor_rev: u64,
    pub messages: Vec<CommentMessage>,
    /// Grow-only tombstones for deleted message IDs so concurrent replies never resurrect them.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub deleted_message_ids: BTreeSet<String>,
    #[serde(default)]
    pub resolved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at_ms: Option<i64>,
    /// Monotonic revision incremented when `resolved` state changes.
    #[serde(default)]
    pub resolved_rev: u64,
}

fn canonical_anchor_key(anchor: &CommentAnchor) -> (u8, &str, u64, u64) {
    match anchor {
        CommentAnchor::World { pos } => (0, "", pos.x.to_bits(), pos.y.to_bits()),
        CommentAnchor::Node { node_id, offset } => (
            1,
            node_id.0.as_str(),
            offset.x.to_bits(),
            offset.y.to_bits(),
        ),
    }
}

fn collect_author_emojis(
    reactions: &BTreeMap<String, Vec<String>>,
    author: &str,
) -> BTreeSet<String> {
    let mut emojis = BTreeSet::new();
    for (emoji, users) in reactions {
        if users.iter().any(|u| u == author) {
            emojis.insert(emoji.clone());
        }
    }
    emojis
}

fn merge_message_reactions(cur: &mut CommentMessage, inc: &CommentMessage) {
    let mut authors = BTreeSet::new();
    for users in cur.reactions.values().chain(inc.reactions.values()) {
        for user in users {
            authors.insert(user.clone());
        }
    }
    for user in cur.reaction_revs.keys().chain(inc.reaction_revs.keys()) {
        authors.insert(user.clone());
    }

    let mut merged: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut merged_revs: BTreeMap<String, u64> = BTreeMap::new();

    for author in authors {
        let cur_explicit = cur.reaction_revs.get(&author).copied();
        let inc_explicit = inc.reaction_revs.get(&author).copied();
        let cur_emojis = collect_author_emojis(&cur.reactions, &author);
        let inc_emojis = collect_author_emojis(&inc.reactions, &author);

        let cur_rev = cur_explicit.unwrap_or(if cur_emojis.is_empty() {
            0
        } else {
            cur.reactions_rev
        });
        let inc_rev = inc_explicit.unwrap_or(if inc_emojis.is_empty() {
            0
        } else {
            inc.reactions_rev
        });

        let chosen = match cur_rev.cmp(&inc_rev) {
            std::cmp::Ordering::Greater => cur_emojis,
            std::cmp::Ordering::Less => inc_emojis,
            std::cmp::Ordering::Equal => cur_emojis.union(&inc_emojis).cloned().collect(),
        };
        let max_rev = cur_rev.max(inc_rev);
        if max_rev > 0 {
            merged_revs.insert(author.clone(), max_rev);
        }
        for emoji in chosen {
            if merged.contains_key(&emoji) || merged.len() < MAX_COMMENT_REACTION_KEYS {
                merged.entry(emoji).or_default().push(author.clone());
            }
        }
    }

    cur.reactions = merged;
    cur.reaction_revs = merged_revs;
    cur.reactions_rev = cur.reactions_rev.max(inc.reactions_rev);
    cur.normalize_reactions();
}

impl CommentThread {
    /// Validate anchor geometry and message bounds.
    #[must_use]
    pub fn is_valid(&self) -> bool {
        self.anchor.is_finite()
            && self.messages.len() <= MAX_COMMENT_MESSAGES
            && self.messages.iter().all(CommentMessage::is_valid)
    }

    /// Deterministically, commutatively merge two comment thread states (CRDT-safe):
    /// - Unions `deleted_message_ids` (grow-only tombstones).
    /// - Unions `messages` by `id` (excluding tombstones) so concurrent replies never overwrite each other.
    /// - Merges per-message `body` using monotonic `body_rev` with deterministic equal-rev tie-breaking.
    /// - Merges reactions per-author using `reaction_revs` so concurrent offline reactions survive.
    /// - Merges `anchor` and `resolved` using monotonic `anchor_rev` / `resolved_rev` with deterministic tie-breaking.
    #[must_use]
    pub fn merge(existing: &Self, incoming: &Self) -> Self {
        let mut deleted_message_ids = existing.deleted_message_ids.clone();
        deleted_message_ids.extend(incoming.deleted_message_ids.iter().cloned());

        let mut by_id: BTreeMap<String, CommentMessage> = BTreeMap::new();
        for msg in &existing.messages {
            if !deleted_message_ids.contains(&msg.id) {
                let mut m = msg.clone();
                m.normalize_reactions();
                by_id.insert(m.id.clone(), m);
            }
        }
        for msg in &incoming.messages {
            if deleted_message_ids.contains(&msg.id) {
                continue;
            }
            let mut inc = msg.clone();
            inc.normalize_reactions();
            match by_id.get_mut(&inc.id) {
                None => {
                    by_id.insert(inc.id.clone(), inc);
                }
                Some(cur) => {
                    let take_incoming_body = match inc.body_rev.cmp(&cur.body_rev) {
                        std::cmp::Ordering::Greater => true,
                        std::cmp::Ordering::Less => false,
                        std::cmp::Ordering::Equal => {
                            (inc.edited_at_ms, inc.body.as_str())
                                > (cur.edited_at_ms, cur.body.as_str())
                        }
                    };
                    if take_incoming_body {
                        cur.body.clone_from(&inc.body);
                        cur.edited_at_ms = inc.edited_at_ms;
                        cur.body_rev = inc.body_rev;
                    }
                    merge_message_reactions(cur, &inc);
                }
            }
        }

        let mut messages: Vec<CommentMessage> = by_id.into_values().collect();
        messages.sort_by(|a, b| {
            a.created_at_ms
                .cmp(&b.created_at_ms)
                .then_with(|| a.id.cmp(&b.id))
        });
        if messages.len() > MAX_COMMENT_MESSAGES {
            messages.truncate(MAX_COMMENT_MESSAGES);
        }

        let take_incoming_anchor = match incoming.anchor_rev.cmp(&existing.anchor_rev) {
            std::cmp::Ordering::Greater => true,
            std::cmp::Ordering::Less => false,
            std::cmp::Ordering::Equal => {
                canonical_anchor_key(&incoming.anchor) > canonical_anchor_key(&existing.anchor)
            }
        };
        let (anchor, anchor_rev) = if take_incoming_anchor {
            (incoming.anchor.clone(), incoming.anchor_rev)
        } else {
            (existing.anchor.clone(), existing.anchor_rev)
        };

        let take_incoming_resolved = match incoming.resolved_rev.cmp(&existing.resolved_rev) {
            std::cmp::Ordering::Greater => true,
            std::cmp::Ordering::Less => false,
            std::cmp::Ordering::Equal => {
                (
                    incoming.resolved_at_ms,
                    incoming.resolved,
                    incoming.resolved_by.as_deref(),
                ) > (
                    existing.resolved_at_ms,
                    existing.resolved,
                    existing.resolved_by.as_deref(),
                )
            }
        };
        let (resolved, resolved_by, resolved_at_ms, resolved_rev) = if take_incoming_resolved {
            (
                incoming.resolved,
                incoming.resolved_by.clone(),
                incoming.resolved_at_ms,
                incoming.resolved_rev,
            )
        } else {
            (
                existing.resolved,
                existing.resolved_by.clone(),
                existing.resolved_at_ms,
                existing.resolved_rev,
            )
        };

        Self {
            anchor,
            anchor_rev,
            messages,
            deleted_message_ids,
            resolved,
            resolved_by,
            resolved_at_ms,
            resolved_rev,
        }
    }

    /// Concise human-readable label for Semantic Tree and FTS5 search.
    #[must_use]
    pub fn describe_label(&self) -> String {
        let Some(first) = self.messages.first() else {
            return if self.resolved {
                "Resolved comment".to_owned()
            } else {
                "Comment".to_owned()
            };
        };
        let snippet: String = first
            .body
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(80)
            .collect();
        let reply_count = self.messages.len().saturating_sub(1);
        let status = if self.resolved {
            "Resolved comment"
        } else {
            "Comment"
        };
        if reply_count > 0 {
            format!(
                "{status} by {}: {snippet} ({reply_count} {})",
                first.author_name,
                if reply_count == 1 { "reply" } else { "replies" }
            )
        } else {
            format!("{status} by {}: {snippet}", first.author_name)
        }
    }
}
