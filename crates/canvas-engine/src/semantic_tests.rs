use super::*;
use canvas_math::Oklch;
use canvas_schema::{BoardId, InkPointDelta, InkStroke};
use canvas_sync::PlainTextCrdt;

fn node_with_kind(id: &str, kind: NodeKind) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 200.0, 120.0),
        rotation_rad: 0.0,
        z_order: "a00001".to_owned(),
        kind,
        extra: BTreeMap::new(),
    }
}

fn ink_node(id: &str, ocr_text: Option<&str>) -> Node {
    node_with_kind(
        id,
        NodeKind::Ink(InkStroke {
            origin: Vec2::ZERO,
            created_at_ms: 1,
            color: Oklch::new(0.2, 0.0, 0.0, 1.0),
            base_width: 2.0,
            points: vec![InkPointDelta {
                dx: 0.0,
                dy: 0.0,
                dt_ms: 0,
                pressure: 0.5,
                tilt_x: 0.0,
                tilt_y: 0.0,
            }],
            ocr_text: ocr_text.map(str::to_owned),
            ocr_confidence: ocr_text.map(|_| 0.91),
            ocr_lang: ocr_text.map(|_| "en".to_owned()),
            ocr_updated_at_ms: ocr_text.map(|_| 10),
        }),
    )
}

#[test]
fn projects_ink_ocr_into_semantic_tree() {
    let mut doc = BoardDoc::new(BoardId("sem-ink".to_owned()));
    let text = PlainTextCrdt::default();
    doc.nodes
        .insert(NodeId("ink-raw".to_owned()), ink_node("ink-raw", None));
    doc.nodes.insert(
        NodeId("ink-blank".to_owned()),
        ink_node("ink-blank", Some("   ")),
    );
    doc.nodes.insert(
        NodeId("ink-ocr".to_owned()),
        ink_node("ink-ocr", Some("  Q4 roadmap  ")),
    );

    let tree = project_semantic_tree(&doc, &text, None);
    assert_eq!(tree.raw_ink_stroke_count, 2);
    let labels: BTreeMap<String, String> = tree
        .reading_order
        .into_iter()
        .map(|n| (n.id.0, n.label))
        .collect();
    assert!(!labels.contains_key("ink-raw"));
    assert!(!labels.contains_key("ink-blank"));
    assert_eq!(
        labels.get("ink-ocr").map(String::as_str),
        Some("Handwriting: Q4 roadmap")
    );
}

#[test]
fn omits_raw_ink_only_groups_and_keeps_semantic_hash_stable_across_raw_ink() {
    let mut doc = BoardDoc::new(BoardId("sem-hash".to_owned()));
    let text = PlainTextCrdt::default();
    let cam = Camera::default();

    assert_eq!(semantic_tree_hash(&doc, &text, None), 0);
    assert_eq!(semantic_tree_hash(&doc, &text, Some(cam)), 0);

    // Adding raw ink strokes and a raw-ink-only group must NOT enter reading_order or change hash.
    let mut grp = node_with_kind("grp-ink", NodeKind::Group);
    grp.bounds = Rect::new(0.0, 0.0, 100.0, 100.0);
    doc.nodes.insert(NodeId("grp-ink".to_owned()), grp);
    let mut raw_child = ink_node("ink-1", None);
    raw_child.parent = Some(NodeId("grp-ink".to_owned()));
    doc.nodes.insert(NodeId("ink-1".to_owned()), raw_child);

    let tree = project_semantic_tree(&doc, &text, None);
    assert!(tree.reading_order.is_empty());
    assert_eq!(tree.raw_ink_stroke_count, 1);
    assert_eq!(semantic_tree_hash(&doc, &text, None), 0);

    // Adding a semantic Section changes the hash; adding more raw ink does NOT.
    doc.nodes.insert(
        NodeId("sec-1".to_owned()),
        node_with_kind(
            "sec-1",
            NodeKind::Section {
                title: "Architecture".to_owned(),
                fill: Oklch::new(0.2, 0.0, 0.0, 0.1),
                is_hidden: false,
            },
        ),
    );
    let h_before = semantic_tree_hash(&doc, &text, None);
    assert_ne!(h_before, 0);

    doc.nodes
        .insert(NodeId("ink-2".to_owned()), ink_node("ink-2", None));
    assert_eq!(semantic_tree_hash(&doc, &text, None), h_before);

    // Writing OCR text onto ink-2 DOES change the semantic hash and adds it to reading_order.
    doc.nodes.insert(
        NodeId("ink-2".to_owned()),
        ink_node("ink-2", Some("Recognized note")),
    );
    let h_after = semantic_tree_hash(&doc, &text, None);
    assert_ne!(h_after, h_before);
    let tree_after = project_semantic_tree(&doc, &text, None);
    assert_eq!(tree_after.reading_order.len(), 2);
    assert_eq!(tree_after.raw_ink_stroke_count, 1);
}

#[test]
fn projects_widget_metadata_and_errors_into_semantic_tree() {
    let mut doc = BoardDoc::new(BoardId("sem-w".to_owned()));
    let text = PlainTextCrdt::default();
    doc.nodes.insert(
        NodeId("w-ok".to_owned()),
        node_with_kind(
            "w-ok",
            NodeKind::Widget {
                bundle_id: "ai.poll".to_owned(),
                state_json: r#"{"votes":4}"#.to_owned(),
                title: Some("Team Poll".to_owned()),
                html: None,
                snapshot_data_url: None,
                summary: Some("4 votes cast".to_owned()),
                error_message: None,
            },
        ),
    );
    doc.nodes.insert(
        NodeId("w-err".to_owned()),
        node_with_kind(
            "w-err",
            NodeKind::Widget {
                bundle_id: "ai.chart".to_owned(),
                state_json: "{}".to_owned(),
                title: Some("Chart".to_owned()),
                html: None,
                snapshot_data_url: None,
                summary: Some("stale".to_owned()),
                error_message: Some("Timed out".to_owned()),
            },
        ),
    );
    doc.nodes.insert(
        NodeId("w-state".to_owned()),
        node_with_kind(
            "w-state",
            NodeKind::Widget {
                bundle_id: "ai.timer".to_owned(),
                state_json: r#"{"minutes":25}"#.to_owned(),
                title: None,
                html: None,
                snapshot_data_url: None,
                summary: None,
                error_message: None,
            },
        ),
    );

    let tree = project_semantic_tree(&doc, &text, None);
    let labels: BTreeMap<String, String> = tree
        .reading_order
        .into_iter()
        .map(|n| (n.id.0, n.label))
        .collect();
    assert_eq!(
        labels.get("w-ok").map(String::as_str),
        Some("Team Poll: 4 votes cast")
    );
    assert_eq!(
        labels.get("w-err").map(String::as_str),
        Some("Chart (Error: Timed out)")
    );
    assert_eq!(
        labels.get("w-state").map(String::as_str),
        Some("Widget ai.timer: minutes=25")
    );
}
