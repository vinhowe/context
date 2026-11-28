use canvas_schema::{AgentTurnId, AtomicPatch, NodeOp};

/// Single entry on the forward-op undo stack.
#[derive(Debug, Clone, PartialEq)]
pub struct UndoEntry {
    pub forward: Vec<NodeOp>,
    pub inverse: Vec<NodeOp>,
    pub agent_turn: Option<AgentTurnId>,
}

/// Unified undo/redo stack supporting both single-action undo and whole-AI-turn undo.
#[derive(Debug, Default, Clone)]
pub struct UndoStack {
    undo: Vec<UndoEntry>,
    redo: Vec<UndoEntry>,
}

impl UndoStack {
    pub fn record(&mut self, patch: &AtomicPatch) {
        if patch.ops.is_empty() && patch.inverse.is_empty() {
            return;
        }
        self.redo.clear();
        self.undo.push(UndoEntry {
            forward: patch.ops.clone(),
            inverse: patch.inverse.clone(),
            agent_turn: patch.agent_turn.clone(),
        });
    }

    #[must_use]
    pub fn pop_undo(&mut self) -> Option<AtomicPatch> {
        let entry = self.undo.pop()?;
        let patch = AtomicPatch {
            ops: entry.inverse.clone(),
            inverse: entry.forward.clone(),
            agent_turn: entry.agent_turn.clone(),
        };
        self.redo.push(entry);
        Some(patch)
    }

    #[must_use]
    pub fn pop_redo(&mut self) -> Option<AtomicPatch> {
        let entry = self.redo.pop()?;
        let patch = AtomicPatch {
            ops: entry.forward.clone(),
            inverse: entry.inverse.clone(),
            agent_turn: entry.agent_turn.clone(),
        };
        self.undo.push(entry);
        Some(patch)
    }

    /// Invert every recorded entry belonging to `turn` in reverse chronological order (1-click AI-turn undo).
    #[must_use]
    pub fn pop_agent_turn(&mut self, turn: &AgentTurnId) -> Option<AtomicPatch> {
        let mut matched = Vec::new();
        let mut kept = Vec::with_capacity(self.undo.len());
        for entry in self.undo.drain(..) {
            if entry.agent_turn.as_ref() == Some(turn) {
                matched.push(entry);
            } else {
                kept.push(entry);
            }
        }
        self.undo = kept;
        if matched.is_empty() {
            return None;
        }
        let mut ops = Vec::new();
        let mut inverse = Vec::new();
        for entry in matched.iter().rev() {
            ops.extend(entry.inverse.iter().cloned());
        }
        for entry in &matched {
            inverse.extend(entry.forward.iter().cloned());
        }
        self.redo.push(UndoEntry {
            forward: inverse.clone(),
            inverse: ops.clone(),
            agent_turn: Some(turn.clone()),
        });
        Some(AtomicPatch {
            ops,
            inverse,
            agent_turn: Some(turn.clone()),
        })
    }

    #[must_use]
    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }

    #[must_use]
    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }
}
