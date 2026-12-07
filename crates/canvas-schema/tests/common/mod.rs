use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, CardChrome, CardStyle, ConnectorCap, ConnectorEndpoint, ConnectorRouting,
    InkPointDelta, InkStroke, MediaFrame, MediaSource, Node, NodeId, NodeKind, TextAlign, TextFont,
    TextSizing,
};
use std::collections::BTreeMap;

pub fn valid_hash() -> BlobHash {
    BlobHash("0123456789abcdef".repeat(4))
}

pub fn mk_node(id: &str, parent: Option<&str>, kind: NodeKind) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: parent.map(|p| NodeId(p.to_owned())),
        bounds: Rect::new(10.0, 20.0, 220.0, 120.0),
        rotation_rad: 0.0,
        z_order: format!("z-{id}"),
        kind,
        extra: BTreeMap::new(),
    }
}

fn sample_ink_node(fill: Oklch) -> Node {
    let pt = InkPointDelta {
        dx: 2.5,
        dy: -1.25,
        dt_ms: 16,
        pressure: 0.75,
        tilt_x: 0.1,
        tilt_y: -0.2,
    };
    mk_node(
        "ink-1",
        None,
        NodeKind::Ink(InkStroke {
            origin: Vec2::new(10.0, -20.0),
            created_at_ms: 1_700_000_000_000,
            color: fill,
            base_width: 3.5,
            points: vec![pt],
            ocr_text: Some("hello".into()),
            ocr_confidence: Some(0.95),
            ocr_lang: Some("en".into()),
            ocr_updated_at_ms: Some(1_700_000_001_000),
        }),
    )
}

fn mk_media(id: &str, source: MediaSource, is_locked: bool) -> Node {
    mk_node(
        id,
        None,
        NodeKind::Media {
            source,
            is_locked,
            crop: None,
            frame: MediaFrame::None,
        },
    )
}

fn sample_card_style(fill: Oklch) -> CardStyle {
    CardStyle {
        chrome: CardChrome::Loose,
        sizing: TextSizing::AutoWidth,
        align: TextAlign::Center,
        font: TextFont::Sketch,
        base_font_size: 18.0,
        text_color: Some(fill),
        ..CardStyle::default()
    }
}

pub fn sample_nodes() -> Vec<Node> {
    let fill = Oklch::new(0.62, 0.19, 255.0, 1.0);
    let style = sample_card_style(fill);
    let cid = |s: &str| NodeId(s.into());
    vec![
        sample_ink_node(fill),
        mk_node(
            "card-1",
            Some("sec-1"),
            NodeKind::Card {
                text_key: "card-1".into(),
                fill,
                style,
            },
        ),
        mk_node("grp-1", None, NodeKind::Group),
        mk_node(
            "sec-1",
            None,
            NodeKind::Section {
                title: "Ideas".into(),
                fill,
                is_hidden: false,
            },
        ),
        mk_node(
            "conn-1",
            None,
            NodeKind::Connector {
                start: ConnectorEndpoint::bound_auto(cid("card-1")),
                end: ConnectorEndpoint::bound_fixed(cid("sec-1"), Vec2::new(1.0, 0.5)),
                color: fill,
                width: 2.5,
                start_cap: ConnectorCap::None,
                end_cap: ConnectorCap::Arrow,
                label: Some("links".into()),
                routing: ConnectorRouting::default(),
            },
        ),
        mk_media(
            "img-1",
            MediaSource::Image {
                blob: valid_hash(),
                mime: "image/png".into(),
            },
            false,
        ),
        mk_media(
            "pdf-1",
            MediaSource::PdfPage {
                blob: valid_hash(),
                page_index: 3,
            },
            true,
        ),
        mk_node(
            "wid-1",
            None,
            NodeKind::Widget {
                bundle_id: "chart.v1".into(),
                state_json: r#"{"v":1}"#.into(),
                title: Some("Chart".into()),
                html: Some("<div>ok</div>".into()),
                snapshot_data_url: Some("data:image/png;base64,iVBORw0KGgo=".into()),
                summary: Some("chart summary".into()),
                error_message: None,
            },
        ),
    ]
}
