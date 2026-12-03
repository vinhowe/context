use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, CardStyle, InkPointDelta, InkStroke, MediaSource, Node, NodeId, NodeKind,
    is_safe_widget_snapshot_url, is_valid_media_mime,
};
use std::collections::BTreeMap;

fn base_node(kind: NodeKind) -> Node {
    Node {
        id: NodeId("n1".to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 200.0, 140.0),
        rotation_rad: 0.0,
        z_order: "a00001".to_owned(),
        kind,
        extra: BTreeMap::new(),
    }
}

#[test]
fn exhaustive_geometry_validates_ink_card_connector_and_widget() {
    let mut stroke = InkStroke {
        origin: Vec2::new(10.0, 20.0),
        created_at_ms: 100,
        color: Oklch::new(0.2, 0.0, 0.0, 1.0),
        base_width: 3.0,
        points: vec![InkPointDelta {
            dx: 1.0,
            dy: 2.0,
            dt_ms: 8,
            pressure: 0.5,
            tilt_x: 0.0,
            tilt_y: 0.0,
        }],
        ocr_text: Some("hello".to_owned()),
        ocr_confidence: Some(0.92),
        ocr_lang: Some("en-US".to_owned()),
        ocr_updated_at_ms: Some(200),
    };
    assert!(base_node(NodeKind::Ink(stroke.clone())).has_valid_geometry());

    stroke.ocr_confidence = Some(1.5);
    assert!(!base_node(NodeKind::Ink(stroke.clone())).has_valid_geometry());
    stroke.ocr_confidence = Some(f32::NAN);
    assert!(!base_node(NodeKind::Ink(stroke.clone())).has_valid_geometry());
    stroke.ocr_confidence = Some(0.8);
    stroke.base_width = 0.0;
    assert!(!base_node(NodeKind::Ink(stroke)).has_valid_geometry());

    let bad_style = CardStyle {
        base_font_size: 0.0,
        ..CardStyle::default()
    };
    assert!(
        !base_node(NodeKind::Card {
            text_key: "k".to_owned(),
            fill: Oklch::new(0.2, 0.0, 0.0, 1.0),
            style: bad_style,
        })
        .has_valid_geometry()
    );

    let mut widget = base_node(NodeKind::Widget {
        bundle_id: "ai.chart".to_owned(),
        state_json: "{bad-json".to_owned(),
        title: Some("Broken Widget".to_owned()),
        html: Some("<script>throw 1</script>".to_owned()),
        snapshot_data_url: None,
        summary: None,
        error_message: Some("ReferenceError: boom".to_owned()),
    });
    assert!(widget.has_valid_geometry());
    assert!(!widget.is_untrusted_widget());
    widget.set_untrusted_widget(true);
    assert!(widget.is_untrusted_widget());
    widget.set_untrusted_widget(false);
    assert!(!widget.is_untrusted_widget());
    widget.bounds.width = 0.0;
    assert!(!widget.has_valid_geometry());
}

#[test]
fn widget_snapshot_url_validator_enforces_safe_schemes_and_size() {
    let safe_urls = [
        "data:image/png;base64,iVBORw0KGgo=",
        "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
        "data:image/webp;base64,UklGRh4AAABXRUJQ",
        "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
        "data:image/svg+xml;charset=utf-8,%3Csvg%20version%3D%221.1%22/%3E",
        "data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http://www.w3.org/2000/svg%22/%3E",
    ];
    for url in safe_urls {
        assert!(is_safe_widget_snapshot_url(url), "expected safe: {url}");
    }

    let unsafe_urls = [
        "",
        "javascript:alert(1)",
        "data:text/html,<p>hi</p>",
        "data:image/svg+xml,<svg><script>alert(1)</script></svg>",
        "data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+",
        "data:image/svg+xml;charset=utf-8; base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+",
        "data:image/svg+xml; base64,PHN2Zz4=",
        "data:image/svg+xml;charset=utf-8;base64 ,PHN2Zz4=",
        "data:image/svg+xml,%3Cscript%3Ealert(1)%3C/script%3E",
        "data:image/svg+xml,%253Cscript%253Ealert(1)%253C/script%253E",
        "data:image/svg+xml,<svg onload=alert(1)/>",
        "data:image/svg+xml;charset=utf-8,%3Csvg%20onClick%20%3D%20alert(1)%3E",
        "data:image/svg+xml,<svg><foreignObject><body>hi</body></foreignObject></svg>",
        "data:image/svg+xml,<svg><a href='JAVASCRIPT:alert(1)'/></svg>",
        "data:image/svg+xml,<svg><a href='&#x6a;avascript:alert(1)'/></svg>",
        "data:image/svg+xml,<svg><use href='data:image/svg+xml;base64,PHN2Zz4='/></svg>",
        "data:image/svg+xml,<svg><rect><set attributeName='onmouseover' to='alert(1)'/></rect></svg>",
        "data:image/svg+xml,<svg><rect><animate attributeName='href' to='javascript:alert(1)'/></rect></svg>",
        "data:image/svg+xml,<svg xmlns:s='http://www.w3.org/2000/svg'><s:script>alert(1)</s:script></svg>",
        "data:image/svg+xml,<svg><x:foreignObject><body/></x:foreignObject></svg>",
    ];
    for url in unsafe_urls {
        assert!(!is_safe_widget_snapshot_url(url), "expected unsafe: {url}");
    }
    let oversized = format!("data:image/png;base64,{}", "A".repeat(512 * 1024 + 1));
    assert!(!is_safe_widget_snapshot_url(&oversized));
}

#[test]
fn backwards_compat_serde_for_legacy_ink_and_widget_json() {
    let legacy_ink: InkStroke = serde_json::from_str(
        r#"{"origin":{"x":1,"y":2},"created_at_ms":10,"color":{"l":0.2,"c":0,"h":0,"a":1},"base_width":3.0,"points":[]}"#,
    )
    .unwrap();
    assert!(legacy_ink.ocr_text.is_none());

    let legacy_widget: NodeKind =
        serde_json::from_str(r#"{"type":"widget","bundle_id":"timer","state_json":"{}"}"#).unwrap();
    assert!(matches!(
        legacy_widget,
        NodeKind::Widget {
            title: None,
            html: None,
            snapshot_data_url: None,
            summary: None,
            error_message: None,
            ..
        }
    ));
}

#[test]
fn media_blob_hash_and_mime_validation() {
    let valid_hash = BlobHash("a".repeat(64));
    assert!(valid_hash.is_valid());
    for bad in [
        String::new(),
        "a".repeat(63),
        "a".repeat(65),
        "A".repeat(64),
        "sha256:test".to_owned(),
        format!("{}g", "a".repeat(63)),
    ] {
        assert!(!BlobHash(bad).is_valid());
    }

    for good_mime in ["image/png", "image/svg+xml"] {
        assert!(is_valid_media_mime(good_mime));
    }
    for bad_mime in [
        "",
        " image/png",
        "imagepng",
        "image/",
        "/png",
        "image/png;charset=utf-8",
    ] {
        assert!(!is_valid_media_mime(bad_mime));
    }
}

#[test]
fn media_geometry_validation() {
    let valid_hash = BlobHash("a".repeat(64));
    let valid_image = base_node(NodeKind::Media {
        source: MediaSource::Image {
            blob: valid_hash.clone(),
            mime: "image/webp".to_owned(),
        },
        is_locked: false,
    });
    assert!(valid_image.has_valid_geometry());

    let mut zero_w = valid_image.clone();
    zero_w.bounds.width = 0.0;
    assert!(!zero_w.has_valid_geometry());

    let mut non_finite_rot = valid_image;
    non_finite_rot.rotation_rad = f64::NAN;
    assert!(!non_finite_rot.has_valid_geometry());

    let valid_pdf = base_node(NodeKind::Media {
        source: MediaSource::PdfPage {
            blob: valid_hash,
            page_index: 0,
        },
        is_locked: true,
    });
    assert!(valid_pdf.has_valid_geometry());

    let bad_pdf = base_node(NodeKind::Media {
        source: MediaSource::PdfPage {
            blob: BlobHash("bad".to_owned()),
            page_index: 2,
        },
        is_locked: false,
    });
    assert!(!bad_pdf.has_valid_geometry());
}
