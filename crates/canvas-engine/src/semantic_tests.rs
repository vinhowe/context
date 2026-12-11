use super::*;
use canvas_math::Oklch;
use canvas_schema::{BoardId, InkPointDelta, InkStroke};
use canvas_sync::PlainTextCrdt;

fn node_with_kind(id: &str, kind: NodeKind) -> Node {
    Node::new(
        NodeId(id.to_owned()),
        Rect::new(0.0, 0.0, 200.0, 120.0),
        "a00001",
        kind,
    )
}

fn ink_node(id: &str, ocr_text: Option<&str>) -> Node {
    let mut stroke = InkStroke::new(
        Vec2::ZERO,
        1,
        Oklch::new(0.2, 0.0, 0.0, 1.0),
        2.0,
        vec![InkPointDelta::new(0.0, 0.0, 0, 0.5, 0.0, 0.0)],
    );
    stroke.ocr_text = ocr_text.map(str::to_owned);
    stroke.ocr_confidence = ocr_text.map(|_| 0.91);
    stroke.ocr_lang = ocr_text.map(|_| "en".to_owned());
    stroke.ocr_updated_at_ms = ocr_text.map(|_| 10);
    node_with_kind(id, NodeKind::Ink(stroke))
}

#[test]
fn projects_ink_ocr_into_semantic_tree() {
    let mut doc = BoardDoc::new(BoardId("sem-ink".to_owned()));
    let text = PlainTextCrdt::default();
    for (id, ocr) in [
        ("ink-raw", None),
        ("ink-blank", Some("   ")),
        ("ink-ocr", Some("  Q4 roadmap  ")),
    ] {
        doc.nodes.insert(NodeId(id.to_owned()), ink_node(id, ocr));
    }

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

    let mut grp = node_with_kind("grp-ink", NodeKind::Group);
    grp.bounds = Rect::new(0.0, 0.0, 100.0, 100.0);
    doc.nodes.insert(NodeId("grp-ink".to_owned()), grp);
    doc.nodes.insert(
        NodeId("ink-1".to_owned()),
        ink_node("ink-1", None).with_parent(NodeId("grp-ink".to_owned())),
    );

    let tree = project_semantic_tree(&doc, &text, None);
    assert!(tree.reading_order.is_empty());
    assert_eq!(tree.raw_ink_stroke_count, 1);
    assert_eq!(semantic_tree_hash(&doc, &text, None), 0);

    doc.nodes.insert(
        NodeId("sec-1".to_owned()),
        node_with_kind(
            "sec-1",
            NodeKind::section("Architecture", Oklch::new(0.2, 0.0, 0.0, 0.1)),
        ),
    );
    let h_before = semantic_tree_hash(&doc, &text, None);
    assert_ne!(h_before, 0);

    doc.nodes
        .insert(NodeId("ink-2".to_owned()), ink_node("ink-2", None));
    assert_eq!(semantic_tree_hash(&doc, &text, None), h_before);

    doc.nodes.insert(
        NodeId("ink-2".to_owned()),
        ink_node("ink-2", Some("Recognized note")),
    );
    assert_ne!(semantic_tree_hash(&doc, &text, None), h_before);
    let tree_after = project_semantic_tree(&doc, &text, None);
    assert_eq!(tree_after.reading_order.len(), 2);
    assert_eq!(tree_after.raw_ink_stroke_count, 1);
}

#[test]
fn projects_widget_metadata_and_errors_into_semantic_tree() {
    let mut doc = BoardDoc::new(BoardId("sem-w".to_owned()));
    let text = PlainTextCrdt::default();
    let widgets = [
        (
            "w-ok",
            "ai.poll",
            r#"{"votes":4}"#,
            Some("Team Poll"),
            Some("4 votes cast"),
            None,
        ),
        (
            "w-err",
            "ai.chart",
            "{}",
            Some("Chart"),
            Some("stale"),
            Some("Timed out"),
        ),
        ("w-state", "ai.timer", r#"{"minutes":25}"#, None, None, None),
    ];
    for (id, bundle_id, state_json, title, summary, error_message) in widgets {
        doc.nodes.insert(
            NodeId(id.to_owned()),
            node_with_kind(
                id,
                NodeKind::Widget {
                    bundle_id: bundle_id.to_owned(),
                    state_json: state_json.to_owned(),
                    title: title.map(str::to_owned),
                    html: None,
                    snapshot_data_url: None,
                    summary: summary.map(str::to_owned),
                    error_message: error_message.map(str::to_owned),
                },
            ),
        );
    }

    let labels: BTreeMap<String, String> = project_semantic_tree(&doc, &text, None)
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
