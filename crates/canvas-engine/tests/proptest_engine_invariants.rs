use canvas_engine::{ActionId, CanvasEngine, GpuFrame, ToolMode};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, BoardId, CardStyle, Command, ConnectorCap, ConnectorEndpoint, EraserMode,
    InkPointDelta, InkStroke, MediaSource, Node, NodeId, NodeKind, NodeTransform, StylusSample,
    TextFont, TextSizing,
};
use canvas_sync::Utf16Splice;
use proptest::prelude::*;
use std::collections::{BTreeMap, BTreeSet};

const VP: Vec2 = Vec2::new(1280.0, 800.0);
const FAKE_SHA: &str = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

fn cfg() -> ProptestConfig {
    ProptestConfig {
        cases: 128,
        failure_persistence: None,
        ..ProptestConfig::default()
    }
}

fn assert_frame_finite(frame: &GpuFrame<'_>, ctx: &str) {
    assert!(
        frame.zoom.is_finite() && frame.zoom > 0.0,
        "{ctx}: bad zoom {}",
        frame.zoom
    );
    assert!(
        frame.rect_floats.iter().all(|v| v.is_finite()),
        "{ctx}: non-finite rect_floats"
    );
    assert!(
        frame.ink_floats.iter().all(|v| v.is_finite()),
        "{ctx}: non-finite ink_floats"
    );
    assert!(
        frame.draw_ops.iter().all(|v| v.is_finite()),
        "{ctx}: non-finite draw_ops"
    );
    assert!(
        frame.glyph_floats.iter().all(|v| v.is_finite()),
        "{ctx}: non-finite glyph_floats"
    );
    assert!(
        frame.slug_curves.iter().all(|v| v.is_finite()),
        "{ctx}: non-finite slug_curves"
    );
    assert!(
        frame.image_quad_floats.iter().all(|v| v.is_finite()),
        "{ctx}: non-finite image_quad_floats"
    );
}

fn make_media(id: &str, bounds: Rect, z_order: &str, is_locked: bool) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order: z_order.to_owned(),
        kind: NodeKind::Media {
            source: MediaSource::Image {
                blob: BlobHash(FAKE_SHA.to_owned()),
                mime: "image/png".to_owned(),
            },
            is_locked,
            crop: None,
            frame: canvas_schema::MediaFrame::None,
        },
        extra: BTreeMap::new(),
    }
}

fn make_section(id: &str, bounds: Rect, z_order: &str) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order: z_order.to_owned(),
        kind: NodeKind::Section {
            title: "Section".to_owned(),
            fill: Oklch::new(0.62, 0.09, 210.0, 0.16),
            is_hidden: false,
        },
        extra: BTreeMap::new(),
    }
}

fn make_connector(
    id: &str,
    start: ConnectorEndpoint,
    end: ConnectorEndpoint,
    z_order: &str,
) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 100.0, 100.0),
        rotation_rad: 0.0,
        z_order: z_order.to_owned(),
        kind: NodeKind::Connector {
            start,
            end,
            color: Oklch::new(0.45, 0.0, 0.0, 1.0),
            width: 2.5,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            label: Some("edge".to_owned()),
            routing: canvas_schema::ConnectorRouting::default(),
        },
        extra: BTreeMap::new(),
    }
}

const HIER_ACTIONS: &[ActionId] = &[
    ActionId::SelectAll,
    ActionId::GroupSelection,
    ActionId::UngroupSelection,
    ActionId::DeleteSelection,
    ActionId::CutSelection,
    ActionId::DuplicateSelection,
    ActionId::AlignLeft,
    ActionId::AlignCenter,
    ActionId::AlignRight,
    ActionId::AlignTop,
    ActionId::AlignMiddle,
    ActionId::AlignBottom,
    ActionId::DistributeHorizontal,
    ActionId::DistributeVertical,
    ActionId::BringForward,
    ActionId::SendBackward,
];

#[derive(Debug, Clone)]
enum HierOp {
    SelectMask(u16),
    Action(u8),
    CopyPaste,
    DragLocked,
    EraseSweep(bool),
    Undo,
}

fn hier_op_strategy() -> impl Strategy<Value = HierOp> {
    prop_oneof![
        4 => any::<u16>().prop_map(HierOp::SelectMask),
        10 => (0_u8..16).prop_map(HierOp::Action),
        2 => Just(HierOp::CopyPaste),
        1 => Just(HierOp::DragLocked),
        2 => any::<bool>().prop_map(HierOp::EraseSweep),
        1 => Just(HierOp::Undo),
    ]
}

fn apply_hier_op(engine: &mut CanvasEngine, op: &HierOp) {
    match op {
        HierOp::SelectMask(mask) => {
            let ids: Vec<NodeId> = engine.doc().nodes.keys().cloned().collect();
            engine.selection = ids
                .into_iter()
                .enumerate()
                .filter(|(i, _)| *i < 16 && ((*mask >> i) & 1) == 1)
                .map(|(_, id)| id)
                .collect();
        }
        HierOp::Action(i) => {
            if let Some(&id) = HIER_ACTIONS.get(usize::from(*i) % HIER_ACTIONS.len()) {
                let _ = engine.run_action(id, VP);
            }
        }
        HierOp::CopyPaste => {
            let _ = engine.run_action(ActionId::CopySelection, VP);
            let _ = engine.run_action(ActionId::PasteSelection, VP);
        }
        HierOp::DragLocked => {
            engine.set_tool_mode(ToolMode::Select);
            engine.select_pointer_down(Vec2::new(60.0, 60.0), false);
            engine.select_pointer_move(Vec2::new(260.0, 260.0), false);
            engine.select_pointer_up(Vec2::new(260.0, 260.0));
        }
        HierOp::EraseSweep(whole) => {
            engine.prefs.eraser_mode = if *whole {
                EraserMode::WholeStroke
            } else {
                EraserMode::VectorSplit
            };
            engine.set_tool_mode(ToolMode::Eraser);
            let s0 = StylusSample {
                screen: Vec2::new(10.0, 10.0),
                timestamp_ms: 1,
                pressure: 0.5,
                tilt_x: 0.0,
                tilt_y: 0.0,
                is_predicted: false,
            };
            let s1 = StylusSample {
                screen: Vec2::new(400.0, 400.0),
                timestamp_ms: 16,
                ..s0
            };
            engine.pointer_down_unified(s0, 0, false);
            engine.pointer_move_unified(&[s1], 0);
            engine.pointer_up_unified(s1);
            engine.set_tool_mode(ToolMode::Select);
        }
        HierOp::Undo => {
            let _ = engine.undo();
        }
    }
}

proptest! {
    #![proptest_config(cfg())]

    #[test]
    fn locked_media_hierarchy_and_unique_z_order_invariants(
        ops in prop::collection::vec(hier_op_strategy(), 1..26),
    ) {
        let mut engine = CanvasEngine::new(BoardId("prop-hier".to_owned()));
        let locked_id = NodeId("locked-bg".to_owned());
        let locked_node = make_media("locked-bg", Rect::new(20.0, 20.0, 240.0, 180.0), "a00001", true);
        engine.dispatch(&Command::CreateNode { node: locked_node.clone(), agent_turn: None }).expect("locked");
        let _ = engine.dispatch(&Command::CreateNode {
            node: make_media("free-img", Rect::new(300.0, 40.0, 180.0, 120.0), "a00002", false),
            agent_turn: None,
        });
        let _ = engine.dispatch(&Command::CreateNode {
            node: make_section("sec-1", Rect::new(10.0, 260.0, 420.0, 280.0), "000001"),
            agent_turn: None,
        });
        for i in 0..4 {
            let _ = engine.create_card(Rect::new(60.0 + f64::from(i) * 140.0, 300.0, 120.0, 80.0), "Card");
        }
        let ink = Node {
            id: NodeId("ink-1".to_owned()),
            parent: None,
            bounds: Rect::new(40.0, 40.0, 220.0, 220.0),
            rotation_rad: 0.0,
            z_order: "a00003".to_owned(),
            kind: NodeKind::Ink(InkStroke {
                origin: Vec2::new(50.0, 50.0),
                created_at_ms: 1,
                color: Oklch::new(0.3, 0.0, 0.0, 1.0),
                base_width: 4.0,
                points: vec![
                    InkPointDelta { dx: 0.0, dy: 0.0, dt_ms: 0, pressure: 0.5, tilt_x: 0.0, tilt_y: 0.0 },
                    InkPointDelta { dx: 200.0, dy: 200.0, dt_ms: 16, pressure: 0.5, tilt_x: 0.0, tilt_y: 0.0 },
                ],
                ocr_text: None,
                ocr_confidence: None,
                ocr_lang: None,
                ocr_updated_at_ms: None,
            }),
            extra: BTreeMap::new(),
        };
        let _ = engine.dispatch(&Command::CreateNode { node: ink, agent_turn: None });

        let mut saw_split_erase = false;
        for (idx, op) in ops.iter().enumerate() {
            if matches!(op, HierOp::EraseSweep(false)) {
                saw_split_erase = true;
            }
            apply_hier_op(&mut engine, op);

            prop_assert!(
                engine.check_invariants().is_ok(),
                "step {} ({:?}) broke invariants: {:?}",
                idx,
                op,
                engine.check_invariants().err()
            );
            for sid in &engine.selection {
                prop_assert!(
                    engine.doc().nodes.contains_key(sid),
                    "step {} ({:?}) left dangling selection {:?}",
                    idx,
                    op,
                    sid
                );
            }

            let cur_locked = engine.doc().nodes.get(&locked_id);
            prop_assert_eq!(cur_locked, Some(&locked_node));

            if matches!(op, HierOp::CopyPaste) {
                let pasted_roots_had_unparented_section = engine
                    .doc()
                    .nodes
                    .values()
                    .filter(|n| matches!(n.kind, NodeKind::Section { .. }) && n.parent.is_some())
                    .all(|n| {
                        n.parent
                            .as_ref()
                            .is_some_and(|p| engine.doc().nodes.contains_key(p))
                    });
                prop_assert!(pasted_roots_had_unparented_section);
            }

            if !saw_split_erase {
                let mut seen_z = BTreeSet::new();
                for n in engine.doc().nodes.values() {
                    prop_assert!(
                        seen_z.insert(n.z_order.as_str()),
                        "step {} ({:?}) duplicate z_order {:?} on {:?}",
                        idx,
                        op,
                        n.z_order,
                        n.id
                    );
                }
            }
        }
    }

    #[test]
    fn connector_binding_routing_and_target_delete_invariants(
        ax in -300_i16..=300_i16,
        ay in -300_i16..=300_i16,
        bx in -300_i16..=300_i16,
        by in -300_i16..=300_i16,
        rot_a in -6_i8..=6_i8,
        rot_b in -6_i8..=6_i8,
        auto_a in any::<bool>(),
        auto_b in any::<bool>(),
        delete_first in any::<bool>(),
    ) {
        let mut engine = CanvasEngine::new(BoardId("prop-conn".to_owned()));
        let a = engine
            .create_styled_card(Rect::new(f64::from(ax), f64::from(ay), 180.0, 90.0), "Alpha\nTwo", CardStyle::card())
            .expect("card a");
        let b = engine
            .create_styled_card(
                Rect::new(f64::from(bx), f64::from(by), 160.0, 80.0),
                "Beta",
                CardStyle::loose(TextSizing::AutoWidth),
            )
            .expect("card b");
        let _ = engine.dispatch(&Command::TransformNodes {
            updates: vec![
                NodeTransform {
                    id: a.clone(),
                    bounds: Rect::new(f64::from(ax), f64::from(ay), 180.0, 90.0),
                    rotation_rad: f64::from(rot_a) * 0.5,
                },
                NodeTransform {
                    id: b.clone(),
                    bounds: Rect::new(f64::from(bx), f64::from(by), 160.0, 80.0),
                    rotation_rad: f64::from(rot_b) * 0.5,
                },
            ],
            agent_turn: None,
        });

        let self_conn = make_connector(
            "self-c",
            ConnectorEndpoint::bound_auto(NodeId("self-c".to_owned())),
            ConnectorEndpoint::Free { pos: Vec2::new(0.0, 0.0) },
            "z00010",
        );
        let self_res = engine.dispatch(&Command::CreateNode { node: self_conn, agent_turn: None });
        prop_assert!(self_res.is_err());

        let ep_a = if auto_a { ConnectorEndpoint::bound_auto(a.clone()) } else { ConnectorEndpoint::bound_fixed(a.clone(), Vec2::new(1.0, 0.5)) };
        let ep_b = if auto_b { ConnectorEndpoint::bound_auto(b.clone()) } else { ConnectorEndpoint::bound_fixed(b.clone(), Vec2::new(0.0, 0.5)) };
        let cid = NodeId("conn-1".to_owned());
        engine
            .dispatch(&Command::CreateNode {
                node: make_connector("conn-1", ep_a.clone(), ep_b.clone(), "z00020"),
                agent_turn: None,
            })
            .expect("bound connector");

        let _ = engine.apply_text_splice(
            &a,
            &Utf16Splice { utf16_start: 0, utf16_delete_len: 0, insert_text: "Extra\n".to_owned() },
            6,
        );
        engine.set_selection_font(TextFont::Serif);
        engine.selection.insert(cid.clone());

        for vc in engine.visible_connectors(VP) {
            prop_assert!(vc.mid_x.is_finite() && vc.mid_y.is_finite());
        }
        if let Some(ch) = engine.selection_overlay().connector_handles {
            prop_assert!(ch.start.is_finite() && ch.end.is_finite());
            prop_assert!(ch.start_bound && ch.end_bound);
        }
        let frame = engine.prepare_frame(VP);
        assert_frame_finite(&frame, "connector frame");
        prop_assert!(!engine.semantic_tree().reading_order.is_empty());

        let victim = if delete_first { a.clone() } else { b.clone() };
        engine.dispatch(&Command::DeleteNodes { ids: vec![victim], agent_turn: None }).expect("del");
        prop_assert!(engine.check_invariants().is_ok());
        if let Some(Node { kind: NodeKind::Connector { start, end, .. }, .. }) = engine.doc().nodes.get(&cid) {
            let detached = if delete_first { start } else { end };
            match detached {
                ConnectorEndpoint::Free { pos } => prop_assert!(pos.is_finite()),
                ConnectorEndpoint::Bound { .. } => prop_assert!(false, "endpoint stayed bound"),
            }
        }
        prop_assert!(engine.undo());
        prop_assert!(engine.check_invariants().is_ok());
        if let Some(Node { kind: NodeKind::Connector { start, end, .. }, .. }) = engine.doc().nodes.get(&cid) {
            prop_assert_eq!(start, &ep_a);
            prop_assert_eq!(end, &ep_b);
        }
    }

    #[test]
    fn nested_containers_ungroup_preserves_acyclic_valid_parents(
        parent_choices in prop::collection::vec(0_u8..4, 2..8),
        is_section in prop::collection::vec(any::<bool>(), 2..8),
        select_mask in 1_u16..256,
    ) {
        let mut engine = CanvasEngine::new(BoardId("prop-ungroup".to_owned()));
        let count = parent_choices.len().min(is_section.len());
        let mut container_ids: Vec<NodeId> = Vec::new();
        for i in 0..count {
            let parent = if i == 0 || parent_choices[i] == 0 {
                None
            } else {
                Some(container_ids[usize::from(parent_choices[i] - 1) % i].clone())
            };
            let id = NodeId(format!("ctr-{i}"));
            let kind = if is_section[i] {
                NodeKind::Section { title: format!("S{i}"), fill: Oklch::new(0.6, 0.08, 200.0, 0.16), is_hidden: false }
            } else {
                NodeKind::Group
            };
            let node = Node {
                id: id.clone(),
                parent,
                bounds: Rect::new(f64::from(u16::try_from(i).unwrap_or(0)) * 20.0, 0.0, 200.0, 140.0),
                rotation_rad: 0.0,
                z_order: format!("a{i:06}"),
                kind,
                extra: BTreeMap::new(),
            };
            let res = engine.dispatch(&Command::CreateNode { node, agent_turn: None });
            prop_assert!(res.is_ok());
            container_ids.push(id);
        }
        // Attach a leaf card to the deepest container.
        let leaf = Node {
            id: NodeId("leaf-card".to_owned()),
            parent: container_ids.last().cloned(),
            bounds: Rect::new(10.0, 10.0, 120.0, 80.0),
            rotation_rad: 0.0,
            z_order: "z00001".to_owned(),
            kind: NodeKind::Card {
                text_key: "leaf-card".to_owned(),
                fill: Oklch::new(0.205, 0.0, 0.0, 1.0),
                style: CardStyle::card(),
            },
            extra: BTreeMap::new(),
        };
        let leaf_res = engine.dispatch(&Command::CreateNode { node: leaf, agent_turn: None });
        prop_assert!(leaf_res.is_ok());

        engine.selection = container_ids
            .iter()
            .enumerate()
            .filter(|(i, _)| ((select_mask >> i) & 1) == 1)
            .map(|(_, id)| id.clone())
            .collect();

        let removed: BTreeSet<NodeId> = engine.selection.clone();
        let before_nodes = engine.doc().nodes.clone();
        let expected_leaf_parent = {
            let mut cur = before_nodes.get(&NodeId("leaf-card".to_owned())).and_then(|n| n.parent.clone());
            while let Some(pid) = &cur {
                if !removed.contains(pid) {
                    break;
                }
                cur = before_nodes.get(pid).and_then(|n| n.parent.clone());
            }
            cur
        };

        let _ = engine.run_action(ActionId::UngroupSelection, VP);
        prop_assert!(
            engine.check_invariants().is_ok(),
            "ungroup broke invariants: {:?}",
            engine.check_invariants().err()
        );
        let actual_leaf_parent = engine
            .doc()
            .nodes
            .get(&NodeId("leaf-card".to_owned()))
            .and_then(|n| n.parent.clone());
        prop_assert_eq!(actual_leaf_parent, expected_leaf_parent);
        if engine.doc().nodes != before_nodes {
            prop_assert!(engine.undo());
            prop_assert!(engine.check_invariants().is_ok());
            prop_assert_eq!(&engine.doc().nodes, &before_nodes);
        }
    }
}
