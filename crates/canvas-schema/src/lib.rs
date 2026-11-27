//! Canonical canvas document schema: typed IDs, nodes, ink strokes,
//! commands, input events (Flight Recorder), and the unified Semantic A11y/AI tree.

mod command;
mod input;
mod node;
mod prefs;
mod semantic;
mod sync;

pub use command::{AtomicPatch, Command, NodeOp, Rejection};
pub use input::{InputEvent, StylusSample};
pub use node::{
    AgentTurnId, BlobHash, BoardId, FolderId, InkPointDelta, InkStroke, MediaSource, Node, NodeId,
    NodeKind,
};
pub use prefs::{EraserMode, ToolPreferences};
pub use semantic::{SemanticNode, SemanticRole, SemanticTree};
pub use sync::{
    ClientId, OpId, PeerPresence, SyncClientMsg, SyncServerMsg, deterministic_peer_hue,
};
