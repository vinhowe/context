#![allow(unexpected_cfgs, reason = "Kani verifier sets cfg(kani)")]
//! Canonical canvas document schema: typed IDs, nodes, ink strokes,
//! commands, input events (Flight Recorder), and the unified Semantic A11y/AI tree.

mod command;
mod comment;
mod connector;
mod input;
#[cfg(kani)]
mod kani_proofs;
mod media;
mod node;
mod prefs;
mod semantic;
mod snapshot_url;
mod sync;
mod text_style;

pub use command::{AtomicPatch, Command, NodeOp, NodeTransform, Rejection};
pub use comment::{
    CommentAnchor, CommentMessage, CommentThread, MAX_COMMENT_AUTHOR_BYTES, MAX_COMMENT_BODY_BYTES,
    MAX_COMMENT_MESSAGES, MAX_COMMENT_REACTION_KEY_BYTES, MAX_COMMENT_REACTION_KEYS,
};
pub use connector::{
    AUTO_ANCHOR, AnchorMode, ConnectorCap, ConnectorEndpoint, ConnectorRouting,
    is_legacy_auto_anchor,
};
pub use input::{InputEvent, StylusSample};
pub use media::detect_media_mime;
pub use node::{
    AgentTurnId, BlobHash, BoardId, FolderId, InkPointDelta, InkStroke, LinkUnfurlSize, MediaFrame,
    MediaSource, Node, NodeId, NodeKind, UNTRUSTED_WIDGET_EXTRA_KEY, is_valid_media_crop,
    is_valid_media_mime,
};
pub use prefs::{EraserMode, ToolPreferences};
pub use semantic::{
    SemanticNode, SemanticRole, SemanticTree, concise_state_preview, describe_media_label,
    describe_widget_label,
};
pub use snapshot_url::{is_safe_widget_snapshot_url, is_valid_http_link_url};
pub use sync::{
    ClientId, ClientKind, DraftRectKind, EphemeralDraft, EphemeralScene, InkLiveTransform,
    LiveNodePose, MAX_PRESENCE_SELECTED_IDS, OpId, PeerPresence, SyncClientMsg, SyncServerMsg,
    deterministic_peer_hue,
};
pub use text_style::{
    CardChrome, CardShape, CardStroke, CardStyle, DEFAULT_NEW_TEXT_FONT_SIZE, TextAlign, TextFont,
    TextSizing, TextVerticalAlign,
};
