use super::*;
use core::mem::{align_of, size_of};

#[test]
fn gpu_abi_pod_structs_match_frozen_byte_sizes_and_strides() {
    fn check<T>(bytes: usize, exact: usize) {
        assert_eq!((size_of::<T>(), align_of::<T>(), bytes), (exact, 4, exact));
    }
    check::<GlyphInstance>(GLYPH_FLOATS_PER_INSTANCE * 4, 64);
    check::<SlugCurve>(SLUG_FLOATS_PER_CURVE * 4, 32);
    check::<SlugBand>(8, 8);
    check::<ImageQuadInstance>(IMAGE_FLOATS_PER_QUAD * 4, 64);
}

#[test]
fn band_meta_bits_never_encode_nan_exponent() {
    let f = GlyphInstance::pack_band_meta(255, 255, 0x7f);
    assert!(f.is_finite());
    assert_eq!(f.to_bits(), 0x007f_ffff);
}

#[test]
fn slug_buffers_persist_across_builds_until_reset() {
    let mut scratch = FrameScratch::default();
    SlugCurve::new([0.0, 0.0], [0.5, 1.0], [1.0, 0.0]).push_to(&mut scratch.slug.curves);
    SlugBand {
        list_offset: 2,
        count: 1,
    }
    .push_to(&mut scratch.slug.bands);
    scratch.slug.bands.push(0);

    let doc = BoardDoc::new(canvas_schema::BoardId("abi".to_owned()));
    let text = canvas_sync::PlainTextCrdt::default();
    let tool = ToolState::Idle;
    let peers = PeerTracker::default();
    let fonts = FontRegistry::default();
    let mut slug_cache = SlugGlyphCache::new();
    let media_statuses = HashMap::new();
    let favicons = FaviconRegistry::default();
    let selection = BTreeSet::new();
    let paused_widgets = BTreeSet::new();
    let inline_edit = InlineEditState::default();
    let mut input = FrameInput {
        doc: &doc,
        text: &text,
        tool: &tool,
        peers: &peers,
        camera: Camera::default(),
        viewport: Vec2::new(1280.0, 800.0),
        dpr: 1.0,
        active_color: Oklch::new(0.5, 0.1, 200.0, 1.0),
        is_dark: true,
        layout: None,
        fonts: &fonts,
        slug_cache: &mut slug_cache,
        media_statuses: &media_statuses,
        favicons: &favicons,
        paused_widgets: &paused_widgets,
        selection: &selection,
        hovered_node: None,
        hover_screen: None,
        tool_mode: ToolMode::Select,
        input_modality: InputModality::Fine,
        inline_edit: &inline_edit,
        html_in_canvas_enabled: false,
    };

    let frame1 = scratch.build(&mut input);
    assert_eq!(frame1.slug_epoch, 0);
    assert_eq!(frame1.slug_curve_count(), 1);
    assert_eq!(frame1.slug_band_u32_count(), 3);

    scratch.reset_slug_buffers();
    let frame2 = scratch.build(&mut input);
    assert_eq!(frame2.slug_epoch, 1);
    assert_eq!(frame2.slug_curve_count(), 0);
    assert_eq!(frame2.slug_band_u32_count(), 0);
}

#[test]
fn pack_u23_bits_never_encodes_nan_exponent() {
    for raw in [0_u32, 1, 42, 0x007f_ffff, 0x7f80_0001, u32::MAX] {
        let packed = pack_u23_bits(raw);
        assert!(packed.is_finite());
        let want = raw & 0x007f_ffff;
        assert_eq!(packed.to_bits(), want);
        assert_eq!(GlyphInstance::pack_band_offset(raw).to_bits(), want);
        assert_eq!(ImageQuadInstance::pack_flags(raw).to_bits(), want);
        assert_eq!(ImageQuadInstance::pack_texture_id(raw).to_bits(), want);
    }
}

#[test]
fn pack_anchor_bounds_handles_non_finite_and_preserves_order() {
    let world = Rect::new(10.0, 20.0, 100.0, 80.0);
    let cam = Camera {
        origin: Vec2::new(5.0, 10.0),
        zoom: 1.0,
    };
    let b = pack_anchor_bounds(world, cam, 4.0);
    assert_eq!(
        (b.min_x, b.min_y, b.max_x, b.max_y),
        (1.0, 6.0, 109.0, 94.0)
    );
    let nan = pack_anchor_bounds(Rect::new(f64::NAN, 20.0, 100.0, 80.0), cam, f64::NAN);
    assert!(nan.min_x.is_finite() && nan.min_y.is_finite());
    assert!(nan.max_x >= nan.min_x && nan.max_y >= nan.min_y);
}
