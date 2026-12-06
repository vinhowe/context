//! Kani bounded symbolic proofs for `canvas-schema` codecs, media magic-byte sniffing,
//! SVG XSS sanitizer state machine, connector anchors, ink transforms, and tool preferences.

use crate::node::{has_event_handler_attr, has_xml_ns_prefix_tag};
use crate::{
    AnchorMode, ClientId, ConnectorEndpoint, EraserMode, InkLiveTransform, NodeId, ToolPreferences,
    detect_media_mime, deterministic_peer_hue,
};
use canvas_math::Vec2;

#[kani::proof]
#[kani::unwind(26)]
fn proof_detect_media_mime_panic_free_and_sound() {
    let bytes: [u8; 24] = kani::any();
    let len: usize = kani::any();
    kani::assume(len <= bytes.len());
    let Some(slice) = bytes.get(..len) else {
        return;
    };
    let mime = detect_media_mime(slice);
    if let Some(m) = mime {
        assert!(matches!(
            m,
            "image/png" | "image/jpeg" | "image/webp" | "application/pdf" | "image/avif"
        ));
    }
    if len >= 8 && slice.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        assert_eq!(mime, Some("image/png"));
    }
    if len >= 3 && slice.starts_with(&[0xFF, 0xD8, 0xFF]) {
        assert_eq!(mime, Some("image/jpeg"));
    }
    if len >= 5 && slice.starts_with(b"%PDF-") {
        assert_eq!(mime, Some("application/pdf"));
    }
}

#[kani::proof]
#[kani::unwind(10)]
fn proof_event_handler_attr_catches_inline_handler_after_any_prefix() {
    let prefix: [u8; 4] = kani::any();
    for b in prefix {
        kani::assume(b < 128);
    }
    let ch: u8 = kani::any();
    kani::assume(ch.is_ascii_lowercase());
    let [p0, p1, p2, p3] = prefix;
    let buf = [p0, p1, p2, p3, b' ', b'o', b'n', ch, b'='];
    if let Ok(s) = core::str::from_utf8(&buf) {
        assert!(has_event_handler_attr(s));
    }
}

#[kani::proof]
#[kani::unwind(7)]
fn proof_xml_ns_prefix_tag_panic_free_and_detects_prefixed_tag() {
    let raw: [u8; 5] = kani::any();
    for b in raw {
        kani::assume(b < 128);
    }
    if let Ok(s) = core::str::from_utf8(&raw) {
        let _ = has_xml_ns_prefix_tag(s);
    }

    let c0: u8 = kani::any();
    kani::assume(c0.is_ascii_lowercase());
    let tag = [b'<', c0, b':', b'a', b'>'];
    if let Ok(s) = core::str::from_utf8(&tag) {
        assert!(has_xml_ns_prefix_tag(s));
    }
}

#[kani::proof]
#[kani::unwind(8)]
fn proof_peer_presence_readonly_isolation() {
    let mut peer = crate::PeerPresence::resting(
        ClientId(String::new()),
        String::new(),
        crate::ClientKind::Guest,
        120.0,
    );
    let cursor = if kani::any() {
        Some(Vec2::new(kani::any(), kani::any()))
    } else {
        None
    };
    let msg = crate::SyncClientMsg::Presence {
        cursor,
        tool: String::from("ink"),
        ephemeral: Some(Box::default()),
        selected: vec![NodeId(String::new())],
        focused: Some(NodeId(String::new())),
    };
    assert!(peer.apply_client_presence(msg, false));
    assert_eq!(peer.tool.as_bytes(), b"select");
    assert!(peer.ephemeral.is_none());
    assert!(peer.selected.is_empty());
    assert!(peer.focused.is_none());
}

#[kani::proof]
fn proof_connector_endpoint_explicit_mode_and_finiteness() {
    let anchor = Vec2::new(kani::any(), kani::any());
    let fixed = ConnectorEndpoint::bound_fixed(NodeId(String::new()), anchor);
    assert_eq!(fixed.effective_anchor_mode(), Some(AnchorMode::Fixed));
    assert!(!fixed.is_auto_bound());
    assert_eq!(fixed.is_finite(), anchor.is_finite());

    let auto = ConnectorEndpoint::bound_auto(NodeId(String::new()));
    assert_eq!(auto.effective_anchor_mode(), Some(AnchorMode::Auto));
    assert!(auto.is_auto_bound());
    assert!(auto.is_finite());

    let legacy = ConnectorEndpoint::Bound {
        node_id: NodeId(String::new()),
        anchor,
        mode: None,
    };
    let mode = legacy.effective_anchor_mode();
    assert!(matches!(mode, Some(AnchorMode::Auto | AnchorMode::Fixed)));
}

#[kani::proof]
fn proof_ink_live_transform_identity_and_finiteness() {
    let px: f64 = kani::any();
    let py: f64 = kani::any();
    kani::assume(px.is_finite() && py.is_finite());
    let pt = Vec2::new(px, py);
    let out = InkLiveTransform::IDENTITY.transform_point(pt);
    assert_eq!(out, pt);

    let xform = InkLiveTransform {
        dx: kani::any(),
        dy: kani::any(),
        pivot: Vec2::new(kani::any(), kani::any()),
        d_rot: kani::any(),
        scale_x: kani::any(),
        scale_y: kani::any(),
    };
    if xform.is_finite() {
        assert!(xform.scale_x > 0.0 && xform.scale_y > 0.0);
    }
}

#[kani::proof]
#[kani::unwind(6)]
fn proof_deterministic_peer_hue_bounded_and_finite() {
    let raw: [u8; 4] = kani::any();
    for b in raw {
        kani::assume(b < 128);
    }
    let len: usize = kani::any();
    kani::assume(len <= raw.len());
    let Some(slice) = raw.get(..len) else {
        return;
    };
    if let Ok(s) = core::str::from_utf8(slice) {
        let hue = deterministic_peer_hue(&ClientId(s.to_owned()));
        assert!(hue.is_finite());
        assert!(hue >= 0.0 && hue < 360.0);
    }
}

#[kani::proof]
fn proof_tool_preferences_presets_bounded_and_eraser_mode_roundtrip() {
    let raw_mode: u8 = kani::any();
    let mode = EraserMode::from_u8(raw_mode);
    assert_eq!(EraserMode::from_u8(mode.to_u8()), mode);

    let mut prefs = ToolPreferences::default();
    let pen_idx: u8 = kani::any();
    let pen_w: f32 = kani::any();
    prefs.set_pen_preset_width(pen_idx, pen_w);
    prefs.select_pen_preset(pen_idx);
    let w = prefs.active_pen_width();
    assert!(w.is_finite());
    assert!((ToolPreferences::MIN_PEN_WIDTH..=ToolPreferences::MAX_PEN_WIDTH).contains(&w));

    let er_idx: u8 = kani::any();
    let er_r: f32 = kani::any();
    prefs.set_eraser_preset_radius(er_idx, er_r);
    prefs.select_eraser_preset(er_idx);
    let r = prefs.active_eraser_radius();
    assert!(r.is_finite());
    assert!((ToolPreferences::MIN_ERASER_RADIUS..=ToolPreferences::MAX_ERASER_RADIUS).contains(&r));
}
