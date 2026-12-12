use canvas_engine::{
    ActionId, CanvasEngine, DRAW_OP_FLOATS, GLYPH_FLOATS_PER_INSTANCE, GpuFrame,
    IMAGE_FLOATS_PER_QUAD, KeyOutcome, KeyPress, RECT_FLOATS_PER_INSTANCE, ResizeHandle, ToolMode,
    ToolState, WidgetCreateSpec,
};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    AtomicPatch, BlobHash, BoardId, CardStyle, ClientId, Command, ConnectorCap, ConnectorEndpoint,
    ConnectorRouting, InkPointDelta, InkStroke, InputEvent, MediaFrame, MediaSource, Node, NodeId,
    NodeKind, NodeOp, OpId, PeerPresence, StylusSample, SyncClientMsg, SyncServerMsg,
};
use canvas_sync::{PushOutcome, SyncServerState, Utf16Splice};
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};

pub const VP: Vec2 = Vec2::new(1280.0, 800.0);
pub const FAKE_SHA: &str = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
pub const VALID_TINY_PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

pub fn sample(x: f64, y: f64, timestamp_ms: i64) -> StylusSample {
    StylusSample::new(Vec2::new(x, y), timestamp_ms, 0.7)
}

pub fn sample_p(x: f64, y: f64, timestamp_ms: i64, pressure: f32) -> StylusSample {
    StylusSample::new(Vec2::new(x, y), timestamp_ms, pressure)
}

pub fn stylus(screen: Vec2, timestamp_ms: i64, pressure: f32, is_predicted: bool) -> StylusSample {
    let mut s = StylusSample::new(screen, timestamp_ms, pressure);
    s.is_predicted = is_predicted;
    s
}

pub fn make_media(id: &str, bounds: Rect, z_order: &str, is_locked: bool) -> Node {
    make_media_with(id, bounds, z_order, is_locked, None, MediaFrame::None)
}

pub fn make_media_with(
    id: &str,
    bounds: Rect,
    z_order: &str,
    is_locked: bool,
    crop: Option<Rect>,
    frame: MediaFrame,
) -> Node {
    make_media_source(
        id,
        bounds,
        z_order,
        MediaSource::Image {
            blob: BlobHash(FAKE_SHA.to_owned()),
            mime: "image/png".to_owned(),
        },
        is_locked,
        crop,
        frame,
    )
}

pub fn make_media_source(
    id: &str,
    bounds: Rect,
    z_order: &str,
    source: MediaSource,
    is_locked: bool,
    crop: Option<Rect>,
    frame: MediaFrame,
) -> Node {
    Node::new(
        NodeId(id.to_owned()),
        bounds,
        z_order,
        NodeKind::Media {
            source,
            is_locked,
            crop,
            frame,
        },
    )
}

pub fn make_section(id: &str, bounds: Rect, z_order: &str) -> Node {
    make_section_titled(id, bounds, "Section", z_order)
}

pub fn make_section_titled(id: &str, bounds: Rect, title: &str, z_order: &str) -> Node {
    Node::new(
        NodeId(id.to_owned()),
        bounds,
        z_order,
        NodeKind::section(title, Oklch::new(0.62, 0.09, 210.0, 0.16)),
    )
}

pub fn make_connector(
    id: &str,
    start: ConnectorEndpoint,
    end: ConnectorEndpoint,
    z_order: &str,
    label: Option<&str>,
) -> Node {
    Node::new(
        NodeId(id.to_owned()),
        Rect::new(0.0, 0.0, 100.0, 100.0),
        z_order,
        NodeKind::Connector {
            start,
            end,
            color: Oklch::new(0.45, 0.0, 0.0, 1.0),
            width: 2.5,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            label: label.map(str::to_owned),
            routing: ConnectorRouting::default(),
        },
    )
}

pub fn make_bound_connector(id: &str, from: &NodeId, to: &NodeId, z_order: &str) -> Node {
    make_connector(
        id,
        ConnectorEndpoint::bound_auto(from.clone()),
        ConnectorEndpoint::bound_auto(to.clone()),
        z_order,
        None,
    )
}

pub fn make_ink_line(id: &str, origin: Vec2, dx: f32, dy: f32, z_order: &str) -> Node {
    let end = Vec2::new(origin.x + f64::from(dx), origin.y + f64::from(dy));
    Node::new(
        NodeId(id.to_owned()),
        Rect::new(
            origin.x.min(end.x) - 2.0,
            origin.y.min(end.y) - 2.0,
            (origin.x - end.x).abs().max(4.0) + 4.0,
            (origin.y - end.y).abs().max(4.0) + 4.0,
        ),
        z_order,
        NodeKind::Ink(InkStroke::new(
            origin,
            1000,
            Oklch::new(0.3, 0.0, 0.0, 1.0),
            3.0,
            vec![
                InkPointDelta::new(0.0, 0.0, 0, 0.5, 0.0, 0.0),
                InkPointDelta::new(dx, dy, 16, 0.5, 0.0, 0.0),
            ],
        )),
    )
}

/// Fluent wrapper around `CanvasEngine` for ergonomic unit & integration tests.
pub struct TestBoard {
    pub engine: CanvasEngine,
}

impl Deref for TestBoard {
    type Target = CanvasEngine;
    fn deref(&self) -> &Self::Target {
        &self.engine
    }
}

impl DerefMut for TestBoard {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.engine
    }
}

impl TestBoard {
    pub fn new(board: &str) -> Self {
        Self {
            engine: CanvasEngine::new(BoardId(board.to_owned())),
        }
    }

    pub fn with_fonts(board: &str) -> Self {
        Self {
            engine: load_engine_with_fonts(board),
        }
    }

    pub fn from_engine(engine: CanvasEngine) -> Self {
        Self { engine }
    }

    pub fn insert(&mut self, node: Node) -> NodeId {
        let id = node.id.clone();
        self.engine.dispatch(&Command::create(node)).unwrap();
        id
    }

    pub fn insert_nodes(&mut self, nodes: Vec<Node>) {
        let ops: Vec<NodeOp> = nodes.into_iter().map(NodeOp::Upsert).collect();
        let _ = self
            .engine
            .sync
            .queue_local_patch(AtomicPatch::new(ops, Vec::new(), None));
    }

    pub fn add_card(&mut self, rect: Rect, text: &str) -> NodeId {
        self.engine.create_card(rect, text).unwrap()
    }

    pub fn add_styled_card(&mut self, rect: Rect, text: &str, style: CardStyle) -> NodeId {
        self.engine.create_styled_card(rect, text, style).unwrap()
    }

    pub fn add_section(&mut self, id: &str, rect: Rect, title: &str, z: &str) -> NodeId {
        self.insert(make_section_titled(id, rect, title, z))
    }

    pub fn add_media(&mut self, id: &str, rect: Rect, z: &str, is_locked: bool) -> NodeId {
        self.insert(make_media(id, rect, z, is_locked))
    }

    pub fn add_media_with(
        &mut self,
        id: &str,
        rect: Rect,
        z: &str,
        is_locked: bool,
        crop: Option<Rect>,
        frame: MediaFrame,
    ) -> NodeId {
        self.insert(make_media_with(id, rect, z, is_locked, crop, frame))
    }

    pub fn add_connector(
        &mut self,
        id: &str,
        start: ConnectorEndpoint,
        end: ConnectorEndpoint,
        z: &str,
        label: Option<&str>,
    ) -> NodeId {
        self.insert(make_connector(id, start, end, z, label))
    }

    pub fn add_bound_connector(&mut self, id: &str, from: &NodeId, to: &NodeId, z: &str) -> NodeId {
        self.insert(make_bound_connector(id, from, to, z))
    }

    pub fn add_ink(&mut self, id: &str, origin: Vec2, dx: f32, dy: f32, z: &str) -> NodeId {
        self.insert(make_ink_line(id, origin, dx, dy, z))
    }

    pub fn add_widget(&mut self, rect: Rect, bundle_id: &str, state_json: &str) -> NodeId {
        self.engine
            .create_widget(
                rect,
                WidgetCreateSpec {
                    bundle_id: bundle_id.to_owned(),
                    title: None,
                    html: None,
                    state_json: state_json.to_owned(),
                    summary: None,
                },
            )
            .unwrap()
    }

    pub fn draw_stroke(&mut self, pts: &[(f64, f64, i64)]) {
        let Some((&(x0, y0, t0), rest)) = pts.split_first() else {
            return;
        };
        let Some((&(xn, yn, tn), mid)) = rest.split_last() else {
            self.click(x0, y0, t0);
            return;
        };
        self.engine
            .handle_input(&InputEvent::PointerDown(sample(x0, y0, t0)));
        if !mid.is_empty() {
            let moves = mid.iter().map(|&(x, y, t)| sample(x, y, t)).collect();
            self.engine.handle_input(&InputEvent::PointerMove(moves));
        }
        self.engine
            .handle_input(&InputEvent::PointerUp(sample(xn, yn, tn)));
    }

    pub fn draw_ink(&mut self, pts: &[(f64, f64, i64)]) -> NodeId {
        let prev = self.engine.tool_mode;
        self.engine.set_tool_mode(ToolMode::Ink);
        let before: std::collections::BTreeSet<NodeId> =
            self.engine.doc().nodes.keys().cloned().collect();
        self.draw_stroke(pts);
        self.engine.set_tool_mode(prev);
        self.engine
            .doc()
            .nodes
            .keys()
            .find(|id| !before.contains(*id))
            .cloned()
            .unwrap()
    }

    pub fn click(&mut self, x: f64, y: f64, ts: i64) {
        self.engine
            .handle_input(&InputEvent::PointerDown(sample(x, y, ts)));
        self.engine
            .handle_input(&InputEvent::PointerUp(sample(x, y, ts + 10)));
    }

    pub fn drag(&mut self, from: (f64, f64), to: (f64, f64), t0: i64) {
        self.engine
            .handle_input(&InputEvent::PointerDown(sample(from.0, from.1, t0)));
        self.engine
            .handle_input(&InputEvent::PointerMove(vec![sample(to.0, to.1, t0 + 16)]));
        self.engine
            .handle_input(&InputEvent::PointerUp(sample(to.0, to.1, t0 + 32)));
    }

    pub fn press_key(
        &mut self,
        key: &str,
        code: &str,
        mods: u8,
        now_ms: i64,
        vp: Vec2,
    ) -> KeyOutcome {
        self.engine.handle_key_down(
            &KeyPress {
                key,
                code,
                mods,
                now_ms,
            },
            vp,
        )
    }

    pub fn group(&mut self, ids: &[&NodeId]) -> NodeId {
        self.engine.selection = ids.iter().map(|id| (*id).clone()).collect();
        let before: std::collections::BTreeSet<NodeId> =
            self.engine.doc().nodes.keys().cloned().collect();
        self.engine.run_action(ActionId::GroupSelection, VP);
        self.engine
            .doc()
            .nodes
            .keys()
            .find(|id| !before.contains(*id))
            .cloned()
            .unwrap()
    }

    pub fn node(&self, id: &NodeId) -> &Node {
        self.engine.doc().nodes.get(id).unwrap()
    }

    pub fn bounds(&self, id: &NodeId) -> Rect {
        self.node(id).bounds
    }

    pub fn select(&mut self, ids: &[&NodeId]) {
        self.engine.selection = ids.iter().map(|id| (*id).clone()).collect();
    }

    pub fn click_unified(&mut self, x: f64, y: f64, t0: i64, mods: u8) {
        self.engine
            .pointer_down_unified(sample(x, y, t0), mods, false);
        self.engine.pointer_up_unified(sample(x, y, t0 + 10));
    }

    pub fn drag_unified(&mut self, from: (f64, f64), to: (f64, f64), t0: i64, mods: u8) {
        self.engine
            .pointer_down_unified(sample(from.0, from.1, t0), mods, false);
        self.engine
            .pointer_move_unified(&[sample(to.0, to.1, t0 + 10)], mods);
        self.engine.pointer_up_unified(sample(to.0, to.1, t0 + 20));
    }

    pub fn splice_text(
        &mut self,
        id: &NodeId,
        utf16_start: usize,
        utf16_delete_len: usize,
        insert_text: &str,
        caret: usize,
    ) -> bool {
        self.engine.apply_text_splice(
            id,
            &Utf16Splice {
                utf16_start,
                utf16_delete_len,
                insert_text: insert_text.to_owned(),
            },
            caret,
        )
    }

    pub fn handle_pos(&self, kind: ResizeHandle) -> Vec2 {
        let ov = self.engine.selection_overlay();
        if let Some(h) = ov.handles.into_iter().find(|h| h.kind == kind) {
            return Vec2::new(h.x, h.y);
        }
        let b = ov.selection_box.unwrap();
        match kind {
            ResizeHandle::N => Vec2::new(b.x + b.width * 0.5, b.y),
            ResizeHandle::S => Vec2::new(b.x + b.width * 0.5, b.y + b.height),
            ResizeHandle::E => Vec2::new(b.x + b.width, b.y + b.height * 0.5),
            ResizeHandle::W => Vec2::new(b.x, b.y + b.height * 0.5),
            _ => panic!("missing handle {kind:?}"),
        }
    }

    pub fn ack_as_snapshot(&mut self, board_id: &str, server_seq: u64) {
        self.engine.sync_connected();
        let acked: Vec<_> = self
            .engine
            .drain_sync_outbox()
            .into_iter()
            .filter_map(|out| match out {
                SyncClientMsg::PushPatch { op_id, .. } => Some(op_id),
                _ => None,
            })
            .collect();
        let nodes: Vec<_> = self.engine.doc().nodes.values().cloned().collect();
        assert!(self.engine.receive_sync_msg(SyncServerMsg::Snapshot {
            board_id: BoardId(board_id.to_owned()),
            server_seq,
            nodes,
            text_snapshot_b64: None,
            acked_ops: acked,
        }));
    }

    pub fn remote_remove(&mut self, seq: u64, id: NodeId) {
        assert!(self.engine.receive_sync_msg(SyncServerMsg::Committed {
            server_seq: seq,
            op_id: OpId {
                client: ClientId("remote".to_owned()),
                seq,
            },
            ops: vec![NodeOp::Remove(id)],
            agent_turn: None,
        }));
    }
}

/// Paired two-client sync & presence harness backed by `SyncServerState`.
pub struct TestPair {
    pub server: SyncServerState,
    pub a: TestBoard,
    pub b: TestBoard,
}

impl TestPair {
    pub fn new(board: &str) -> Self {
        Self::named(board, "actor", "Actor", "viewer", "Viewer")
    }

    pub fn named(board: &str, a_id: &str, a_name: &str, b_id: &str, b_name: &str) -> Self {
        Self::with_kinds(
            board,
            (a_id, a_name, canvas_schema::ClientKind::Web),
            (b_id, b_name, canvas_schema::ClientKind::Web),
        )
    }

    pub fn with_kinds(
        board: &str,
        a_spec: (&str, &str, canvas_schema::ClientKind),
        b_spec: (&str, &str, canvas_schema::ClientKind),
    ) -> Self {
        let board_id = BoardId(board.to_owned());
        let server = SyncServerState::new(board_id.clone());
        let mut a = CanvasEngine::new(board_id.clone());
        a.set_client_identity(ClientId(a_spec.0.to_owned()), a_spec.1.to_owned(), a_spec.2);
        let mut b = CanvasEngine::new(board_id);
        b.set_client_identity(ClientId(b_spec.0.to_owned()), b_spec.1.to_owned(), b_spec.2);
        a.sync_connected();
        b.sync_connected();
        let _ = a.drain_sync_outbox();
        let _ = b.drain_sync_outbox();
        Self {
            server,
            a: TestBoard::from_engine(a),
            b: TestBoard::from_engine(b),
        }
    }

    pub fn sync_a_to_b(&mut self) -> Option<PeerPresence> {
        sync_commits(&mut self.server, &mut self.a, &mut self.b)
    }

    pub fn sync_b_to_a(&mut self) -> Option<PeerPresence> {
        sync_commits(&mut self.server, &mut self.b, &mut self.a)
    }

    pub fn sync_both(&mut self) {
        for _ in 0..4 {
            let _ = self.sync_a_to_b();
            let _ = self.sync_b_to_a();
        }
    }
}

pub fn sync_commits(
    server: &mut SyncServerState,
    src: &mut CanvasEngine,
    dst: &mut CanvasEngine,
) -> Option<PeerPresence> {
    let mut last_presence = None;
    for msg in src.drain_sync_outbox() {
        match msg {
            SyncClientMsg::Hello { last_seen_seq, .. } => {
                for reply in server.handle_hello(last_seen_seq) {
                    let _ = src.receive_sync_msg(reply);
                }
            }
            SyncClientMsg::PushPatch { op_id, patch } => match server.handle_push(op_id, patch) {
                PushOutcome::Broadcast(bcast) => {
                    let _ = src.receive_sync_msg(bcast.clone());
                    let _ = dst.receive_sync_msg(bcast);
                }
                PushOutcome::IdempotentAck(r) | PushOutcome::Rejected(r) => {
                    let _ = src.receive_sync_msg(r);
                }
            },
            SyncClientMsg::Presence {
                cursor,
                tool,
                ephemeral,
                selected,
                focused,
            } => {
                last_presence = Some(PeerPresence {
                    client_id: src.sync.client_id.clone(),
                    display_name: src.sync.display_name.clone(),
                    is_agent: false,
                    client_kind: src.sync.client_kind,
                    cursor,
                    tool,
                    hue: 210.0,
                    ephemeral: ephemeral.map(|b| *b),
                    selected,
                    focused,
                });
            }
            SyncClientMsg::TextUpdate {
                update_b64,
                agent_turn,
            } => {
                if let Ok(Some(bcast)) =
                    server.handle_text_update(src.sync.client_id.clone(), update_b64, agent_turn)
                {
                    let _ = src.receive_sync_msg(bcast.clone());
                    let _ = dst.receive_sync_msg(bcast);
                }
            }
        }
    }
    last_presence
}

pub fn take_presence(engine: &mut CanvasEngine) -> PeerPresence {
    try_take_presence(engine).unwrap()
}

pub fn try_take_presence(engine: &mut CanvasEngine) -> Option<PeerPresence> {
    engine
        .drain_sync_outbox()
        .into_iter()
        .rev()
        .find_map(|m| match m {
            SyncClientMsg::Presence {
                cursor,
                tool,
                ephemeral,
                selected,
                focused,
            } => Some(PeerPresence {
                client_id: engine.sync.client_id.clone(),
                display_name: engine.sync.display_name.clone(),
                is_agent: false,
                client_kind: engine.sync.client_kind,
                cursor,
                tool,
                hue: 210.0,
                ephemeral: ephemeral.map(|b| *b),
                selected,
                focused,
            }),
            _ => None,
        })
}

#[derive(Debug, Clone, Copy)]
pub struct UnpackedRect {
    pub origin_rel_x: f32,
    pub origin_rel_y: f32,
    pub width: f32,
    pub height: f32,
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
    pub corner_radius: f32,
    pub rotation_rad: f32,
    pub stroke_width: f32,
    pub stroke_mode: f32,
}

pub fn unpack_rects(rect_floats: &[f32]) -> Vec<UnpackedRect> {
    rect_floats
        .chunks_exact(RECT_FLOATS_PER_INSTANCE)
        .map(|c| UnpackedRect {
            origin_rel_x: c[0],
            origin_rel_y: c[1],
            width: c[2],
            height: c[3],
            r: c[4],
            g: c[5],
            b: c[6],
            a: c[7],
            corner_radius: c[8],
            rotation_rad: c[9],
            stroke_width: c[10],
            stroke_mode: c[11],
        })
        .collect()
}

#[derive(Debug, Clone, Copy)]
pub struct UnpackedGlyph {
    pub origin_rel_x: f32,
    pub origin_rel_y: f32,
    pub m00: f32,
    pub m01: f32,
    pub m10: f32,
    pub m11: f32,
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

pub fn unpack_glyphs(glyph_floats: &[f32]) -> Vec<UnpackedGlyph> {
    glyph_floats
        .chunks_exact(GLYPH_FLOATS_PER_INSTANCE)
        .map(|c| UnpackedGlyph {
            origin_rel_x: c[0],
            origin_rel_y: c[1],
            m00: c[2],
            m01: c[3],
            m10: c[4],
            m11: c[5],
            r: c[6],
            g: c[7],
            b: c[8],
            a: c[9],
        })
        .collect()
}

#[expect(clippy::cast_possible_truncation, reason = "non-neg op span")]
#[expect(clippy::cast_sign_loss, reason = "clamped >= 0")]
pub fn unpack_draw_ops(draw_ops: &[f32]) -> Vec<(f32, usize, usize)> {
    let idx = |v: f32| v.max(0.0) as usize;
    draw_ops
        .chunks_exact(DRAW_OP_FLOATS)
        .map(|op| (op[0], idx(op[1]), idx(op[2])))
        .collect()
}

#[derive(Debug, Clone, Copy)]
pub struct UnpackedImageQuad {
    pub rotation_rad: f32,
    pub corner_radius: f32,
    pub flags: u32,
    pub texture_id: u32,
    pub tint_a: f32,
}

pub fn unpack_image_quads(floats: &[f32]) -> Vec<UnpackedImageQuad> {
    floats
        .chunks_exact(IMAGE_FLOATS_PER_QUAD)
        .map(|c| UnpackedImageQuad {
            rotation_rad: c[8],
            corner_radius: c[9],
            flags: c[10].to_bits(),
            texture_id: c[11].to_bits(),
            tint_a: c[15],
        })
        .collect()
}

pub fn assert_rect_approx(actual: Rect, expected: Rect, tol: f64) {
    assert!(
        (actual.x - expected.x).abs() <= tol
            && (actual.y - expected.y).abs() <= tol
            && (actual.width - expected.width).abs() <= tol
            && (actual.height - expected.height).abs() <= tol,
        "rect mismatch: actual={actual:?} expected={expected:?} tol={tol}"
    );
}

pub fn select_mask(engine: &mut CanvasEngine, mask: u16) {
    let ids: Vec<NodeId> = engine.doc().nodes.keys().cloned().collect();
    engine.selection = ids
        .into_iter()
        .enumerate()
        .filter(|(i, _)| *i < 16 && ((mask >> i) & 1) == 1)
        .map(|(_, id)| id)
        .collect();
}

pub fn assert_frame_finite(frame: &GpuFrame<'_>, ctx: &str) {
    assert!(
        frame.zoom.is_finite() && frame.zoom > 0.0,
        "{ctx}: bad zoom {}",
        frame.zoom
    );
    for (name, buf) in [
        ("rect_floats", frame.rect_floats),
        ("ink_floats", frame.ink_floats),
        ("draw_ops", frame.draw_ops),
        ("glyph_floats", frame.glyph_floats),
        ("slug_curves", frame.slug_curves),
        ("image_quad_floats", frame.image_quad_floats),
    ] {
        assert!(
            buf.iter().all(|v| v.is_finite()),
            "{ctx}: non-finite {name}"
        );
    }
}

pub fn assert_engine_consistent(engine: &CanvasEngine, context: &str) {
    assert!(
        engine.check_invariants().is_ok(),
        "{context}: invariant violation: {:?}",
        engine.check_invariants().err()
    );
    let nodes = &engine.doc().nodes;
    for sid in &engine.selection {
        assert!(
            nodes.contains_key(sid),
            "{context}: dangling selection id {sid:?}"
        );
    }
    if let ToolState::EditingText { node_id, .. } = &engine.tool {
        assert!(
            nodes
                .get(node_id)
                .is_some_and(|n| matches!(n.kind, NodeKind::Card { .. })),
            "{context}: dangling EditingText node {node_id:?}"
        );
    }
    if let ToolState::InteractingWidget { node_id } = &engine.tool {
        assert!(
            nodes
                .get(node_id)
                .is_some_and(|n| matches!(n.kind, NodeKind::Widget { .. })),
            "{context}: dangling InteractingWidget node {node_id:?}"
        );
    }
    for (id, node) in nodes {
        if let NodeKind::Connector { start, end, .. } = &node.kind {
            for ep in [start, end] {
                if let ConnectorEndpoint::Bound { node_id, .. } = ep {
                    assert_ne!(node_id, id, "{context}: self-bound connector {id:?}");
                    assert!(
                        nodes.contains_key(node_id),
                        "{context}: connector {id:?} bound to missing {node_id:?}"
                    );
                }
            }
        }
    }
}

pub fn assets_fonts_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join("assets/fonts")
}

pub fn load_engine_with_fonts(board: &str) -> CanvasEngine {
    let mut engine = CanvasEngine::new(BoardId(board.to_owned()));
    let loaded = engine.load_fonts_from_dir(&assets_fonts_dir()).unwrap();
    assert!(loaded >= 30);
    engine
}
