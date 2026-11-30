//! Canonical canvas document schema: typed IDs, nodes, ink strokes,
//! commands, input events (Flight Recorder), and the unified Semantic A11y/AI tree.

mod command;
mod input;
mod node;
mod prefs;
mod semantic;
mod sync;

pub use command::{AtomicPatch, Command, NodeOp, NodeTransform, Rejection};
pub use input::{InputEvent, StylusSample};
pub use node::{
    AgentTurnId, BlobHash, BoardId, CardChrome, CardStyle, ConnectorCap, ConnectorEndpoint,
    FolderId, InkPointDelta, InkStroke, MediaSource, Node, NodeId, NodeKind, TextAlign, TextFont,
    TextSizing, is_safe_widget_snapshot_url, is_valid_media_mime,
};
pub use prefs::{EraserMode, ToolPreferences};
pub use semantic::{SemanticNode, SemanticRole, SemanticTree};
pub use sync::{
    ClientId, ClientKind, DraftRectKind, EphemeralDraft, EphemeralScene, InkLiveTransform,
    LiveNodePose, OpId, PeerPresence, SyncClientMsg, SyncServerMsg, deterministic_peer_hue,
};
