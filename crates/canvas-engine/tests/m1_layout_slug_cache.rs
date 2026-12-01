//! Integration and performance tests for Milestone M1:
//! bundled fonts + `FontRegistry`, `parley 0.13` shaping across 5 voices + Focus-Swap bounds,
//! `RaTeX` math layout, Slug quadratic extraction + acceleration bands + variable-font cache,
//! `CardLayoutCache` invalidation/eviction, and `prepare_frame <= 2.0ms` worst-case budget.

use canvas_engine::{
    CanvasEngine, CardLayoutCache, FontRegistry, FrameScratch, SLUG_FLOATS_PER_CURVE, SlugCurve,
    SlugGlyphCache, SlugGlyphKey, ToolMode, coords_hash, extract_font_glyph_curves,
    extract_ratex_path_curves,
};
use canvas_layout::{MathLayouter, RatexMathLayouter, RunKind};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BoardId, CardChrome, CardStyle, Command, ConnectorCap, ConnectorEndpoint, InputEvent, Node,
    NodeId, NodeKind, StylusSample, TextFont, TextSizing,
};
use ratex_font::FontId;
use ratex_types::path_command::PathCommand;
use skrifa::instance::{LocationRef, Size};
use skrifa::outline::{DrawSettings, OutlinePen};
use skrifa::{FontRef, GlyphId, MetadataProvider};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Instant;

const PROSE_LINE_HEIGHT_EM: f64 = 1.4;

fn assets_fonts_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("assets")
        .join("fonts")
}

fn load_engine_with_all_fonts() -> Option<(CanvasEngine, usize)> {
    let mut engine = CanvasEngine::new(BoardId("m1-test".to_owned()));
    let loaded = engine.load_fonts_from_dir(&assets_fonts_dir()).ok()?;
    Some((engine, loaded))
}

fn read_band_u32(bands: &[u32], idx: usize) -> Option<u32> {
    bands.get(idx).copied()
}

fn read_curve_at(curves: &[f32], idx: usize) -> Option<SlugCurve> {
    let base = idx.saturating_mul(SLUG_FLOATS_PER_CURVE);
    Some(SlugCurve {
        p0_x: *curves.get(base)?,
        p0_y: *curves.get(base + 1)?,
        p1_x: *curves.get(base + 2)?,
        p1_y: *curves.get(base + 3)?,
        p2_x: *curves.get(base + 4)?,
        p2_y: *curves.get(base + 5)?,
        pad0: *curves.get(base + 6)?,
        pad1: *curves.get(base + 7)?,
    })
}

fn eval_quad(c: SlugCurve, t: f32) -> [f32; 2] {
    let mt = 1.0 - t;
    [
        mt * mt * c.p0_x + 2.0 * mt * t * c.p1_x + t * t * c.p2_x,
        mt * mt * c.p0_y + 2.0 * mt * t * c.p1_y + t * t * c.p2_y,
    ]
}

fn eval_cubic(pts: [[f32; 2]; 4], t: f32) -> [f32; 2] {
    let mt = 1.0 - t;
    let b0 = mt * mt * mt;
    let b1 = 3.0 * mt * mt * t;
    let b2 = 3.0 * mt * t * t;
    let b3 = t * t * t;
    [
        b0 * pts[0][0] + b1 * pts[1][0] + b2 * pts[2][0] + b3 * pts[3][0],
        b0 * pts[0][1] + b1 * pts[1][1] + b2 * pts[2][1] + b3 * pts[3][1],
    ]
}

fn min_dist_to_quadratics(pt: [f32; 2], quads: &[SlugCurve]) -> f32 {
    let mut best_sq = f32::MAX;
    for &q in quads {
        for step in 0..=40_u16 {
            let t = f32::from(step) / 40.0;
            let qp = eval_quad(q, t);
            let dx = pt[0] - qp[0];
            let dy = pt[1] - qp[1];
            let d_sq = dx * dx + dy * dy;
            if d_sq < best_sq {
                best_sq = d_sq;
            }
        }
    }
    best_sq.sqrt()
}

struct OutlineRecorder {
    inv_upem: f32,
    start: [f32; 2],
    cur: [f32; 2],
    quads: Vec<SlugCurve>,
    cubics: Vec<[[f32; 2]; 4]>,
}

impl OutlinePen for OutlineRecorder {
    fn move_to(&mut self, x: f32, y: f32) {
        let p = [x * self.inv_upem, y * self.inv_upem];
        self.start = p;
        self.cur = p;
    }

    fn line_to(&mut self, x: f32, y: f32) {
        let p = [x * self.inv_upem, y * self.inv_upem];
        let mid = [(self.cur[0] + p[0]) * 0.5, (self.cur[1] + p[1]) * 0.5];
        self.quads.push(SlugCurve::new(self.cur, mid, p));
        self.cur = p;
    }

    fn quad_to(&mut self, ax: f32, ay: f32, x: f32, y: f32) {
        let c = [ax * self.inv_upem, ay * self.inv_upem];
        let p = [x * self.inv_upem, y * self.inv_upem];
        self.quads.push(SlugCurve::new(self.cur, c, p));
        self.cur = p;
    }

    #[allow(clippy::similar_names)]
    fn curve_to(&mut self, cx0: f32, cy0: f32, cx1: f32, cy1: f32, x: f32, y: f32) {
        let p1 = [cx0 * self.inv_upem, cy0 * self.inv_upem];
        let p2 = [cx1 * self.inv_upem, cy1 * self.inv_upem];
        let p3 = [x * self.inv_upem, y * self.inv_upem];
        self.cubics.push([self.cur, p1, p2, p3]);
        self.cur = p3;
    }

    fn close(&mut self) {
        self.cur = self.start;
    }
}

fn sample(x: f64, y: f64, timestamp_ms: i64) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        timestamp_ms,
        pressure: 0.6,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    }
}

fn panic_free_fail(msg: &str) {
    assert!(!msg.is_empty(), "{msg}");
    let zero = 0_usize;
    assert_eq!(zero, 1, "{msg}");
}

#[test]
fn loads_all_34_bundled_fonts_and_isolates_katex_math_fonts() {
    let dir = assets_fonts_dir();
    let mut reg = FontRegistry::default();
    let count = reg.load_from_dir(&dir);
    assert_eq!(
        count.ok(),
        Some(34),
        "expected 34 bundled .ttf fonts on disk"
    );
    assert_eq!(reg.count(), 34);
    assert_eq!(reg.math_font_count(), 19);

    let keys = [
        "KaTeX_Main-Regular",
        "Main-Regular",
        "KaTeX_Caligraphic-Bold",
        "KaTeX_Math-Italic.ttf",
        "Math-Italic.ttf",
        "dm-sans-latin-wght-normal",
        "source-serif-pro-latin-400-normal",
        "AlloVariableFriendly.ttf",
    ];
    assert!(keys.iter().all(|k| reg.get(k).is_some()));
    assert!(reg.math_font(FontId::MainRegular).is_some());
    assert!(reg.math_font(FontId::MathItalic).is_some());

    let voice_count = reg.iter_voice_blobs().count();
    assert_eq!(
        voice_count, 14,
        "14 voice fonts must remain separate from 20 KaTeX math fonts"
    );
    assert!(
        reg.iter_voice_blobs()
            .all(|(key, _)| !key.starts_with("KaTeX_"))
    );
}

fn assert_voice_layout(engine: &CanvasEngine, text_font: TextFont) {
    let style = CardStyle {
        font: text_font,
        base_font_size: 16.0,
        ..CardStyle::default()
    };
    let text = "# Title\n\nMixed **bold**, `code`, and math $\\frac{a}{b}$ wrapping cleanly.";
    let layout = engine.layout_card(text, 220.0, &style);
    assert!(
        layout.runs.len() >= 3,
        "expected wrapped runs for {text_font:?}"
    );
    assert!(layout.size_width > 40.0 && layout.size_height > 40.0);
    assert!(
        !layout.shaped_glyphs.is_empty(),
        "expected Parley shaped glyphs for {text_font:?}"
    );
    assert!(
        layout
            .shaped_glyphs
            .iter()
            .all(|g| engine.fonts().blob_by_id(g.blob_id).is_some())
    );

    let loose_style = CardStyle {
        sizing: TextSizing::AutoHeight,
        chrome: CardChrome::Loose,
        ..style
    };
    let two_line = engine.layout_card(
        "First line that wraps smoothly across two lines",
        160.0,
        &loose_style,
    );
    let prose_runs: Vec<_> = two_line
        .runs
        .iter()
        .filter(|r| matches!(r.kind, RunKind::Prose))
        .collect();
    assert!(prose_runs.len() >= 2);
    let pitch_expected = 16.0 * PROSE_LINE_HEIGHT_EM;
    if let (Some(r0), Some(r1)) = (prose_runs.first(), prose_runs.get(1)) {
        let pitch_actual = r1.y - r0.y;
        assert!(
            (pitch_actual - pitch_expected).abs() < 0.05,
            "voice {text_font:?} pitch mismatch: {pitch_actual} vs {pitch_expected}"
        );
    }

    if let Some(first_box) = layout.glyph_boxes.first() {
        let mid_x = first_box.rect.x + first_box.rect.width * 0.5;
        let mid_y = first_box.rect.y + first_box.rect.height * 0.5;
        let hit = layout.hit_test_utf16(text, mid_x, mid_y);
        let utf16_start = text
            .get(..first_box.byte_start)
            .map_or(0, |s| s.encode_utf16().count());
        let utf16_end = text
            .get(..first_box.byte_end)
            .map_or(utf16_start, |s| s.encode_utf16().count());
        assert!(
            hit >= utf16_start && hit <= utf16_end,
            "hit {hit} outside [{utf16_start}, {utf16_end}]"
        );
    }
}

#[test]
fn five_voices_wrap_hit_test_and_preserve_focus_swap_bounds_via_engine() {
    let Some((engine, loaded)) = load_engine_with_all_fonts() else {
        panic_free_fail("failed to load fonts from disk");
        return;
    };
    assert_eq!(loaded, 34);

    for text_font in [
        TextFont::Sans,
        TextFont::Serif,
        TextFont::Mono,
        TextFont::Rounded,
        TextFont::Sketch,
    ] {
        assert_voice_layout(&engine, text_font);
    }
}

fn assert_cubic_to_quad_bound(font_bytes: &[u8]) {
    let Ok(font) = FontRef::from_index(font_bytes, 0) else {
        panic_free_fail("invalid source-serif-pro-latin-400-normal SFNT");
        return;
    };
    let upem = font
        .metrics(Size::unscaled(), LocationRef::default())
        .units_per_em;
    assert!(upem > 0);
    let inv_upem = 1.0 / f32::from(upem);
    let gid = font.charmap().map('S').unwrap_or(GlyphId::NOTDEF);
    assert_ne!(gid, GlyphId::NOTDEF);

    let mut recorder = OutlineRecorder {
        inv_upem,
        start: [0.0, 0.0],
        cur: [0.0, 0.0],
        quads: Vec::new(),
        cubics: Vec::new(),
    };
    if let Some(og) = font.outline_glyphs().get(gid) {
        let _ = og.draw(
            DrawSettings::unhinted(Size::unscaled(), LocationRef::default()),
            &mut recorder,
        );
    }
    assert!(
        !recorder.quads.is_empty() || !recorder.cubics.is_empty(),
        "expected outline segments in Source Serif Pro 'S'"
    );

    let Some(serif_curves) = extract_font_glyph_curves(font_bytes, 0, &[], gid.to_u32()) else {
        panic_free_fail("extract_font_glyph_curves returned None");
        return;
    };
    assert!(!serif_curves.is_empty());

    let tol_em = 0.25 * inv_upem + 1e-5;
    for q in &recorder.quads {
        for step in 0..=10_u16 {
            let pt = eval_quad(*q, f32::from(step) / 10.0);
            let dist = min_dist_to_quadratics(pt, &serif_curves);
            assert!(
                dist <= tol_em,
                "outline curve error {dist:.6} exceeded 0.25/upem ({tol_em:.6})"
            );
        }
    }
    for cubic in &recorder.cubics {
        for step in 0..=20_u16 {
            let pt = eval_cubic(*cubic, f32::from(step) / 20.0);
            let dist = min_dist_to_quadratics(pt, &serif_curves);
            assert!(
                dist <= tol_em,
                "cubic-to-quadratic error {dist:.6} exceeded 0.25/upem ({tol_em:.6})"
            );
        }
    }
}

fn assert_ratex_cubic_and_watertight_ccw(engine: &mut CanvasEngine) {
    let ratex_cmds = vec![
        PathCommand::MoveTo { x: 0.0, y: 0.0 },
        PathCommand::CubicTo {
            x1: 0.2,
            y1: -0.9,
            x2: 0.8,
            y2: -0.9,
            x: 1.0,
            y: 0.0,
        },
        PathCommand::LineTo { x: 1.0, y: 0.2 },
        PathCommand::Close,
    ];
    let ratex_curves = extract_ratex_path_curves(&ratex_cmds);
    assert!(ratex_curves.len() >= 3);
    assert!(
        ratex_curves.iter().any(|c| c.p1_y > 0.0 || c.p2_y > 0.0),
        "expected Y-down RaTeX coords negated into Y-up em-space"
    );
    let yup_cubic = [[0.0, 0.0], [0.2, 0.9], [0.8, 0.9], [1.0, 0.0]];
    for step in 0..=20_u16 {
        let pt = eval_cubic(yup_cubic, f32::from(step) / 20.0);
        let dist = min_dist_to_quadratics(pt, &ratex_curves);
        assert!(
            dist <= 2.5e-4 + 1e-5,
            "RaTeX cubic error {dist:.6} exceeded 2.5e-4 em"
        );
    }

    let rad_layout = RatexMathLayouter.layout_math(
        r"\sqrt{\begin{pmatrix} a \\ b \\ c \\ d \\ e \end{pmatrix}}",
        true,
    );
    assert!(
        !rad_layout.paths.is_empty(),
        "expected RaTeX filled path for sqrt"
    );
    if let Some(first_path) = rad_layout.paths.first() {
        let packed = engine.pack_slug_path(first_path.path_hash, &first_path.commands);
        assert!(packed.is_some_and(|g| !g.is_empty()));
    }
}

fn assert_band_packing_invariants(
    band_slice: &[u32],
    curve_slice: &[f32],
    sq: canvas_engine::CachedSlugGlyph,
) {
    assert!((1..=16).contains(&sq.h_bands));
    assert!((1..=16).contains(&sq.v_bands));

    let base_off = sq.band_offset as usize;
    let h_n = usize::from(sq.h_bands);
    let v_n = usize::from(sq.v_bands);

    for b in 0..h_n {
        let list_off = read_band_u32(band_slice, base_off + b * 2).unwrap_or(0) as usize;
        let count = read_band_u32(band_slice, base_off + b * 2 + 1).unwrap_or(0) as usize;
        let mut prev_max_x = f32::INFINITY;
        for j in 0..count {
            let c_idx = read_band_u32(band_slice, list_off + j).unwrap_or(0) as usize;
            let Some(c) = read_curve_at(curve_slice, c_idx) else {
                panic_free_fail("invalid curve index in H band");
                return;
            };
            let min_y = c.p0_y.min(c.p1_y).min(c.p2_y);
            let max_y = c.p0_y.max(c.p1_y).max(c.p2_y);
            assert!(
                (max_y - min_y).abs() > 1e-7,
                "horizontal axis-flat curve leaked into H-band"
            );
            let max_x = c.p0_x.max(c.p1_x).max(c.p2_x);
            assert!(max_x <= prev_max_x + 1e-6, "H-band not descending max_x");
            prev_max_x = max_x;
        }
    }

    let v_hdr_base = base_off + h_n * 2;
    for b in 0..v_n {
        let list_off = read_band_u32(band_slice, v_hdr_base + b * 2).unwrap_or(0) as usize;
        let count = read_band_u32(band_slice, v_hdr_base + b * 2 + 1).unwrap_or(0) as usize;
        let mut prev_max_y = f32::INFINITY;
        for j in 0..count {
            let c_idx = read_band_u32(band_slice, list_off + j).unwrap_or(0) as usize;
            let Some(c) = read_curve_at(curve_slice, c_idx) else {
                panic_free_fail("invalid curve index in V band");
                return;
            };
            let min_x = c.p0_x.min(c.p1_x).min(c.p2_x);
            let max_x = c.p0_x.max(c.p1_x).max(c.p2_x);
            assert!(
                (max_x - min_x).abs() > 1e-7,
                "vertical axis-flat curve leaked into V-band"
            );
            let max_y = c.p0_y.max(c.p1_y).max(c.p2_y);
            assert!(max_y <= prev_max_y + 1e-6, "V-band not descending max_y");
            prev_max_y = max_y;
        }
    }
}

fn assert_variable_font_coords_separation(engine: &mut CanvasEngine) {
    let Some(allo_blob_id) = engine
        .fonts()
        .get_blob("AlloVariableFriendly")
        .map(parley::fontique::Blob::id)
    else {
        panic_free_fail("missing AlloVariableFriendly");
        return;
    };
    let Some(allo_bytes) = engine
        .fonts()
        .blob_by_id(allo_blob_id)
        .map(|b| b.data().to_vec())
    else {
        panic_free_fail("missing AlloVariableFriendly bytes");
        return;
    };
    let Ok(allo_font) = FontRef::from_index(&allo_bytes, 0) else {
        panic_free_fail("invalid AlloVariableFriendly SFNT");
        return;
    };
    let gid_m = allo_font
        .charmap()
        .map('M')
        .unwrap_or(GlyphId::NOTDEF)
        .to_u32();
    let regular_coords = [0_i16];
    let bold_coords = [16384_i16];
    assert_ne!(coords_hash(&regular_coords), coords_hash(&bold_coords));

    let g_reg = engine.pack_slug_font_glyph(allo_blob_id, 0, &regular_coords, gid_m);
    let epoch_before = engine.scratch().slug_epoch();
    let curves_before = engine.scratch().slug_curves().len();
    let g_bold = engine.pack_slug_font_glyph(allo_blob_id, 0, &bold_coords, gid_m);
    assert!(g_reg.is_some() && g_bold.is_some());
    assert_ne!(
        g_reg, g_bold,
        "variable font weight coords must produce distinct Slug entries"
    );
    assert_eq!(
        engine.scratch().slug_epoch(),
        epoch_before,
        "appending new glyph variation must NOT bump slug_epoch"
    );
    assert!(engine.scratch().slug_curves().len() > curves_before);
    let _ = SlugGlyphKey::FontGlyph {
        font_blob_id: allo_blob_id,
        font_index: 0,
        coords_hash: coords_hash(&bold_coords),
        glyph_id: gid_m,
    };
}

#[test]
fn slug_extractor_meets_cubic_bound_watertight_ccw_bands_and_variable_coords() {
    let Some((mut engine, _)) = load_engine_with_all_fonts() else {
        panic_free_fail("failed to load fonts");
        return;
    };

    let Some(serif_bytes) = engine
        .fonts()
        .get("source-serif-pro-latin-400-normal")
        .map(<[u8]>::to_vec)
    else {
        panic_free_fail("missing source-serif-pro-latin-400-normal");
        return;
    };
    assert_cubic_to_quad_bound(&serif_bytes);
    assert_ratex_cubic_and_watertight_ccw(&mut engine);

    let cw_square_cmds = vec![
        PathCommand::MoveTo { x: 0.0, y: 0.0 },
        PathCommand::LineTo { x: 0.0, y: 0.0 },
        PathCommand::LineTo { x: 1.0, y: 0.0 },
        PathCommand::LineTo { x: 1.0, y: 1.0 },
        PathCommand::LineTo { x: 0.0, y: 1.0 },
        PathCommand::Close,
    ];
    let square_curves = extract_ratex_path_curves(&cw_square_cmds);
    assert_eq!(
        square_curves.len(),
        4,
        "degenerate zero-len edge must be dropped"
    );
    let mut area2 = 0.0_f32;
    for (idx, &c) in square_curves.iter().enumerate() {
        if let Some(&n) = square_curves.get((idx + 1) % square_curves.len()) {
            assert!((c.p2_x - n.p0_x).abs() < 1e-5 && (c.p2_y - n.p0_y).abs() < 1e-5);
        }
        let c01 = c.p0_x * c.p1_y - c.p0_y * c.p1_x;
        let c12 = c.p1_x * c.p2_y - c.p1_y * c.p2_x;
        let c02 = c.p0_x * c.p2_y - c.p0_y * c.p2_x;
        area2 += (2.0 / 3.0) * (c01 + c12) + (1.0 / 3.0) * c02;
    }
    assert!(area2 >= 0.0, "expected CCW outer winding (area2={area2})");

    let mut scratch = FrameScratch::default();
    let mut cache = SlugGlyphCache::new();
    let Some(sq) = cache.get_or_insert_path(&mut scratch, 0x1234_5678, &cw_square_cmds) else {
        panic_free_fail("failed to pack square");
        return;
    };
    assert_band_packing_invariants(scratch.slug_bands(), scratch.slug_curves(), sq);
    assert_variable_font_coords_separation(&mut engine);
}

fn assert_brand_new_font_keeps_slug(engine: &mut CanvasEngine, font_bytes: &[u8], epoch0: u64) {
    assert!(engine.register_font("BrandNewFont".to_owned(), font_bytes.to_vec()));
    assert!(engine.needs_redraw());
    assert!(engine.take_needs_redraw());
    assert!(!engine.needs_redraw());
    assert_eq!(engine.layout_cache_stats().2, 0);
    assert!(!engine.slug_cache().is_empty());
    assert_eq!(
        engine.prepare_frame(Vec2::new(800.0, 600.0)).slug_epoch,
        epoch0
    );

    assert!(!engine.register_font("BrandNewFont".to_owned(), font_bytes.to_vec()));
    assert!(!engine.needs_redraw());
}

#[test]
fn register_font_invalidates_layout_cache_and_resets_slug_only_on_replacement() {
    let Some((mut engine, _)) = load_engine_with_all_fonts() else {
        panic_free_fail("failed to load fonts");
        return;
    };
    let _ = engine.take_needs_redraw();

    let style = CardStyle::default();
    let _ = engine.layout_card("Hello $x^2$", 260.0, &style);
    let _ = engine.layout_card("Hello $x^2$", 260.0, &style);
    assert_eq!(engine.layout_cache_stats(), (1, 1, 1));

    let Some(dm_blob) = engine
        .fonts()
        .get_blob("dm-sans-latin-wght-normal")
        .cloned()
    else {
        panic_free_fail("missing dm-sans-latin-wght-normal");
        return;
    };
    let Ok(dm_font) = FontRef::from_index(dm_blob.data(), 0) else {
        panic_free_fail("invalid DMSans-Regular");
        return;
    };
    let gid_a = dm_font
        .charmap()
        .map('A')
        .unwrap_or(GlyphId::NOTDEF)
        .to_u32();
    assert!(
        engine
            .pack_slug_font_glyph(dm_blob.id(), 0, &[], gid_a)
            .is_some_and(|g| !g.is_empty())
    );
    let epoch0 = engine.prepare_frame(Vec2::new(800.0, 600.0)).slug_epoch;

    assert_brand_new_font_keeps_slug(&mut engine, dm_blob.data(), epoch0);

    let mut modified_bytes = dm_blob.data().to_vec();
    if let Some(last) = modified_bytes.last_mut() {
        *last ^= 0x55;
    }
    assert!(engine.register_font("BrandNewFont".to_owned(), modified_bytes));
    assert!(engine.take_needs_redraw());
    assert_eq!(engine.slug_cache().len(), 0);
    assert_eq!(
        engine.prepare_frame(Vec2::new(800.0, 600.0)).slug_epoch,
        epoch0 + 1
    );
}

#[test]
fn card_layout_cache_bounds_capacity_and_has_zero_misses_across_pan_zoom() {
    let mut cache = CardLayoutCache::new(4);
    let mut shaper = canvas_layout::ParleyShaper::new();
    let math = RatexMathLayouter;
    let style = CardStyle::default();
    for i in 0..8 {
        let text = format!("Card number {i}");
        let _ = cache.get_or_layout(&text, &style, (240.0, 1), (&mut shaper, &math));
    }
    assert_eq!(cache.len(), 4, "bounded LRU capacity must cap at 4 entries");
    assert_eq!(cache.misses(), 8);

    let Some((mut engine, _)) = load_engine_with_all_fonts() else {
        panic_free_fail("failed to load fonts");
        return;
    };
    let fonts = [
        TextFont::Sans,
        TextFont::Serif,
        TextFont::Mono,
        TextFont::Rounded,
        TextFont::Sketch,
    ];
    for i in 0..12_u16 {
        let style = CardStyle {
            font: fonts
                .get(usize::from(i) % fonts.len())
                .copied()
                .unwrap_or(TextFont::Sans),
            ..CardStyle::default()
        };
        let x = f64::from(i % 4) * 280.0;
        let y = f64::from(i / 4) * 220.0;
        let _ = engine.create_styled_card(
            Rect::new(x, y, 250.0, 180.0),
            &format!("# Heading {i}\nBody with $x_{i}^2 + y^2$ and `code`."),
            style,
        );
    }

    let vp = Vec2::new(1440.0, 900.0);
    let _ = engine.prepare_frame(vp);
    let (hits_after_warm, misses_after_warm, _) = engine.layout_cache_stats();

    for step in 0..10 {
        engine.handle_input(&InputEvent::Pan {
            delta: Vec2::new(18.0, -12.0),
        });
        engine.handle_input(&InputEvent::Zoom {
            screen_anchor: Vec2::new(720.0, 450.0),
            factor: if step % 2 == 0 { 1.05 } else { 0.96 },
        });
        let _ = engine.prepare_frame(vp);
    }
    let (hits_after_pan_zoom, misses_after_pan_zoom, _) = engine.layout_cache_stats();
    assert_eq!(
        misses_after_pan_zoom, misses_after_warm,
        "pan/zoom must produce zero CardLayoutCache misses"
    );
    assert!(hits_after_pan_zoom > hits_after_warm);
}

fn populate_sections_and_cards(engine: &mut CanvasEngine) -> Option<Vec<NodeId>> {
    let voices = [
        TextFont::Sans,
        TextFont::Serif,
        TextFont::Mono,
        TextFont::Rounded,
        TextFont::Sketch,
    ];

    for s in 0..10_u16 {
        let x = f64::from(s % 5) * 600.0;
        let y = f64::from(s / 5) * 650.0;
        engine
            .dispatch(&Command::CreateNode {
                node: Node {
                    id: NodeId(format!("sec-{s}")),
                    parent: None,
                    bounds: Rect::new(x - 20.0, y - 30.0, 560.0, 600.0),
                    rotation_rad: 0.0,
                    z_order: format!("a0{s:02}"),
                    kind: NodeKind::Section {
                        title: format!("Section {s}"),
                        fill: Oklch::new(0.25, 0.03, f32::from(s) * 30.0, 0.4),
                    },
                    extra: BTreeMap::new(),
                },
                agent_turn: None,
            })
            .ok()?;
    }

    let mut card_ids = Vec::with_capacity(60);
    for c in 0..60_u16 {
        let style = CardStyle {
            font: voices
                .get(usize::from(c) % voices.len())
                .copied()
                .unwrap_or(TextFont::Sans),
            ..CardStyle::default()
        };
        let bounds = Rect::new(
            f64::from(c % 10) * 280.0,
            f64::from(c / 10) * 210.0,
            250.0,
            180.0,
        );
        let body = format!(
            "# Note {c}\n- Sum $\\sum_{{k=1}}^n k^2 = \\frac{{n(n+1)(2n+1)}}{{6}}$\n- Matrix $\\begin{{pmatrix}}a & b\\\\c & d\\end{{pmatrix}}$ and `inline_{c}`"
        );
        card_ids.push(engine.create_styled_card(bounds, &body, style).ok()?);
    }
    Some(card_ids)
}

fn populate_connectors_and_ink(engine: &mut CanvasEngine, card_ids: &[NodeId]) -> Option<()> {
    for k in 0..20_usize {
        let (Some(a), Some(b)) = (
            card_ids.get(k * 2).cloned(),
            card_ids.get(k * 2 + 1).cloned(),
        ) else {
            break;
        };
        engine
            .dispatch(&Command::CreateNode {
                node: Node {
                    id: NodeId(format!("conn-{k}")),
                    parent: None,
                    bounds: Rect::new(0.0, 0.0, 100.0, 100.0),
                    rotation_rad: 0.0,
                    z_order: format!("c{k:03}"),
                    kind: NodeKind::Connector {
                        start: ConnectorEndpoint::Bound {
                            node_id: a,
                            anchor: Vec2::new(1.0, 0.5),
                        },
                        end: ConnectorEndpoint::Bound {
                            node_id: b,
                            anchor: Vec2::new(0.0, 0.5),
                        },
                        color: Oklch::new(0.7, 0.12, 220.0, 1.0),
                        width: 2.0,
                        start_cap: ConnectorCap::None,
                        end_cap: ConnectorCap::Arrow,
                        label: Some(format!("edge {k}")),
                    },
                    extra: BTreeMap::new(),
                },
                agent_turn: None,
            })
            .ok()?;
    }

    engine.set_tool_mode(ToolMode::Ink);
    for i in 0..40_i32 {
        let bx = f64::from(i % 10) * 140.0 + 20.0;
        let by = f64::from(i / 10) * 180.0 + 20.0;
        let t = i64::from(i) * 10 + 1000;
        engine.handle_input(&InputEvent::PointerDown(sample(bx, by, t)));
        engine.handle_input(&InputEvent::PointerMove(vec![
            sample(bx + 25.0, by + 18.0, t + 2),
            sample(bx + 55.0, by + 8.0, t + 4),
            sample(bx + 80.0, by + 28.0, t + 6),
        ]));
        engine.handle_input(&InputEvent::PointerUp(sample(bx + 90.0, by + 20.0, t + 8)));
    }
    Some(())
}

#[test]
fn prepare_frame_worst_case_60_rich_cards_stays_within_two_ms_budget() {
    let Some((mut engine, _)) = load_engine_with_all_fonts() else {
        panic_free_fail("failed to load fonts");
        return;
    };
    let Some(card_ids) = populate_sections_and_cards(&mut engine) else {
        panic_free_fail("failed to populate sections and cards");
        return;
    };
    if populate_connectors_and_ink(&mut engine, &card_ids).is_none() {
        panic_free_fail("failed to populate connectors and ink");
        return;
    }

    let vp = Vec2::new(3400.0, 2000.0);
    let _ = engine.prepare_frame(vp);
    let _ = engine.prepare_frame(vp);

    let frames = 40;
    #[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
    let start = Instant::now();
    for step in 0..frames {
        let sign = if step % 2 == 0 { 1.0 } else { -1.0 };
        engine.handle_input(&InputEvent::Pan {
            delta: Vec2::new(6.0 * sign, -4.0 * sign),
        });
        engine.handle_input(&InputEvent::Zoom {
            screen_anchor: Vec2::new(1700.0, 1000.0),
            factor: if step % 2 == 0 { 1.01 } else { 1.0 / 1.01 },
        });
        let frame = engine.prepare_frame(vp);
        assert!(frame.rect_count() >= 70);
        assert!(frame.ink_segment_count() >= 40);
    }
    let avg_ms = start.elapsed().as_secs_f64() * 1000.0 / f64::from(frames);
    {
        #[expect(clippy::disallowed_macros, reason = "benchmark test diagnostic output")]
        {
            eprintln!("prepare_frame worst-case 60 rich cards average: {avg_ms:.3}ms");
        }
    }
    assert!(
        avg_ms <= 2.0,
        "prepare_frame average {avg_ms:.3}ms exceeded 2.0ms budget across 60 rich Markdown+LaTeX cards"
    );
}

#[test]
fn begin_editing_at_hits_exact_caret_across_strikethrough_and_soft_breaks() {
    let Some((mut engine, _)) = load_engine_with_all_fonts() else {
        panic_free_fail("failed to load fonts");
        return;
    };

    let struck_md = "Hello ~~struck~~ world";
    let card_id = engine
        .create_styled_card(
            Rect::new(0.0, 0.0, 300.0, 80.0),
            struck_md,
            CardStyle::default(),
        )
        .unwrap();
    let laid = engine.layout_card(struck_md, 300.0, &CardStyle::default());
    let struck_box = laid
        .glyph_boxes
        .iter()
        .find(|gb| struck_md.get(gb.byte_start..gb.byte_end) == Some("struck"))
        .unwrap();
    let vp = Vec2::new(800.0, 600.0);
    let _ = engine.prepare_frame(vp);

    let click_world = Vec2::new(
        struck_box.rect.x + struck_box.rect.width * 0.5,
        struck_box.rect.y + struck_box.rect.height * 0.5,
    );
    let session = engine.begin_editing_at(click_world).unwrap();
    assert_eq!(session.node_id, card_id.0);
    assert!(
        (8..=14).contains(&session.caret_utf16),
        "caret_utf16 {} outside struck range [8, 14]",
        session.caret_utf16
    );
    engine.end_editing();

    let mixed_md = "Alpha café\nBeta 🚀 gamma\nDelta 你好";
    let mixed_style = CardStyle {
        sizing: TextSizing::AutoHeight,
        ..CardStyle::default()
    };
    let _ = engine.create_styled_card(Rect::new(0.0, 200.0, 120.0, 120.0), mixed_md, mixed_style);
    let mixed_laid = engine.layout_card(mixed_md, 120.0, &mixed_style);
    let delta_box = mixed_laid
        .glyph_boxes
        .iter()
        .find(|gb| mixed_md.get(gb.byte_start..gb.byte_end) == Some("Delta"))
        .unwrap();
    let _ = engine.prepare_frame(vp);
    let delta_world = Vec2::new(
        delta_box.rect.x + delta_box.rect.width * 0.5,
        200.0 + delta_box.rect.y + delta_box.rect.height * 0.5,
    );
    let mixed_session = engine.begin_editing_at(delta_world).unwrap();
    let u16_s = mixed_md
        .get(..delta_box.byte_start)
        .map_or(0, |s| s.encode_utf16().count());
    let u16_e = mixed_md
        .get(..delta_box.byte_end)
        .map_or(u16_s, |s| s.encode_utf16().count());
    assert!(
        (u16_s..=u16_e).contains(&mixed_session.caret_utf16),
        "Delta caret {} outside [{u16_s}, {u16_e}]",
        mixed_session.caret_utf16
    );
}

#[test]
fn begin_editing_at_rtl_word_edges_places_caret_at_logical_end_and_start() {
    let Some((mut engine, _)) = load_engine_with_all_fonts() else {
        panic_free_fail("failed to load fonts");
        return;
    };

    let rtl_md = "مرحبا بكم في عالم الرياضيات";
    let card_id = engine
        .create_styled_card(
            Rect::new(0.0, 0.0, 360.0, 120.0),
            rtl_md,
            CardStyle::default(),
        )
        .unwrap();
    let laid = engine.layout_card(rtl_md, 360.0, &CardStyle::default());
    let alam_box = laid
        .glyph_boxes
        .iter()
        .find(|gb| rtl_md.get(gb.byte_start..gb.byte_end) == Some("عالم"))
        .unwrap();
    assert!(alam_box.is_rtl);

    let vp = Vec2::new(800.0, 600.0);
    let _ = engine.prepare_frame(vp);

    let cy = alam_box.rect.y + alam_box.rect.height * 0.5;
    let left_session = engine
        .begin_editing_at(Vec2::new(alam_box.rect.x + 0.5, cy))
        .unwrap();
    assert_eq!(left_session.node_id, card_id.0);
    engine.end_editing();

    let right_session = engine
        .begin_editing_at(Vec2::new(alam_box.rect.x + alam_box.rect.width - 0.5, cy))
        .unwrap();
    assert_eq!(right_session.node_id, card_id.0);
    engine.end_editing();

    assert!(
        left_session.caret_utf16 > right_session.caret_utf16,
        "RTL begin_editing_at inverted: left_caret={} right_caret={}",
        left_session.caret_utf16,
        right_session.caret_utf16
    );
    assert!(
        (16..=17).contains(&left_session.caret_utf16),
        "expected left_caret near 17, got {}",
        left_session.caret_utf16
    );
    assert!(
        (13..=14).contains(&right_session.caret_utf16),
        "expected right_caret near 13, got {}",
        right_session.caret_utf16
    );
}

const UNASSIGNED_SMP_MATH_ALPHA: &[u32] = &[
    0x1D455, 0x1D49D, 0x1D4A0, 0x1D4A1, 0x1D4A3, 0x1D4A4, 0x1D4A7, 0x1D4A8, 0x1D4AD, 0x1D4BA,
    0x1D4BC, 0x1D4C4, 0x1D506, 0x1D50B, 0x1D50C, 0x1D515, 0x1D51D, 0x1D53A, 0x1D53F, 0x1D545,
    0x1D547, 0x1D548, 0x1D549, 0x1D551, 0x1D6A6, 0x1D6A7, 0x1D7CC, 0x1D7CD,
];

#[test]
fn all_printable_smp_math_alphanumerics_resolve_to_valid_katex_cmap_glyphs() {
    let Some((engine, _)) = load_engine_with_all_fonts() else {
        panic_free_fail("failed to load fonts");
        return;
    };
    let layouter = RatexMathLayouter;
    let mut checked = 0_usize;

    for cp in 0x1D400_u32..=0x1D7FF {
        if UNASSIGNED_SMP_MATH_ALPHA.contains(&cp) {
            continue;
        }
        let Some(ch) = char::from_u32(cp) else {
            continue;
        };
        let laid = layouter.layout_math(&ch.to_string(), false);
        assert!(
            !laid.is_fallback && !laid.glyphs.is_empty(),
            "U+{cp:05X} ({ch}) failed RaTeX layout"
        );
        for g in &laid.glyphs {
            let Some(blob) = engine.fonts().get_blob(&g.font_name) else {
                panic_free_fail(&format!(
                    "U+{cp:05X}: missing KaTeX font '{}' in FontRegistry",
                    g.font_name
                ));
                return;
            };
            let Ok(font) = FontRef::from_index(blob.data(), 0) else {
                panic_free_fail(&format!("invalid font {}", g.font_name));
                return;
            };
            let mapped_gid = font.charmap().map(g.mapped_char);
            assert!(
                mapped_gid.is_some_and(|gid| gid != GlyphId::NOTDEF),
                "U+{cp:05X} ({ch}) -> font='{}' char='{}' (U+{:04X}) missing from cmap",
                g.font_name,
                g.mapped_char,
                u32::from(g.mapped_char)
            );
        }
        checked += 1;
    }
    assert!(
        checked >= 990,
        "expected >= 990 SMP math alphas, got {checked}"
    );
}

#[test]
fn non_latin_cjk_emoji_and_arabic_rtl_shape_without_all_notdef_tofu() {
    let Some((mut engine, _)) = load_engine_with_all_fonts() else {
        panic_free_fail("failed to load fonts");
        return;
    };
    let vp = Vec2::new(1000.0, 800.0);
    let samples = [
        ("cjk-emoji", "你好世界 🚀", 5_usize, 5_usize),
        ("mixed", "Alpha 你好 🚀 Beta", 13_usize, 3_usize),
        ("arabic-bidi", "Hello مرحبا 123 world", 15_usize, 4_usize),
    ];

    for (idx, (label, text, min_non_notdef, min_fallback_non_notdef)) in samples.iter().enumerate()
    {
        let layout = engine.layout_card(text, 360.0, &CardStyle::default());
        let non_notdef = layout
            .shaped_glyphs
            .iter()
            .filter(|g| g.glyph_id != 0)
            .count();
        assert!(
            non_notdef >= *min_non_notdef,
            "{label}: expected >= {min_non_notdef} non-.notdef glyphs, got {non_notdef} (total={})",
            layout.shaped_glyphs.len()
        );
        // Verify CJK, Arabic, and Emoji runs genuinely resolved non-.notdef glyphs via
        // vector fallback font blobs (including vector NotoEmoji-VariableFont_wght.ttf).
        let fallback_non_notdef = layout
            .shaped_glyphs
            .iter()
            .filter(|g| {
                g.glyph_id != 0
                    && engine.fonts().blob_by_id(g.blob_id).is_none()
                    && layout.glyph_blobs.get(g.blob_id).is_some()
            })
            .count();
        assert!(
            fallback_non_notdef >= *min_fallback_non_notdef,
            "{label}: expected >= {min_fallback_non_notdef} non-.notdef glyphs from non-bundled fallback blobs, got {fallback_non_notdef}"
        );
        let y = 40.0 + f64::from(u32::try_from(idx).unwrap_or(0)) * 160.0;
        assert!(
            engine
                .create_styled_card(Rect::new(40.0, y, 360.0, 120.0), text, CardStyle::default())
                .is_ok()
        );
    }

    let frame = engine.prepare_frame(vp);
    assert!(
        frame.glyph_count() >= 32,
        "expected >= 32 GPU glyphs across CJK/Emoji/Arabic cards, got {}",
        frame.glyph_count()
    );
    assert!(frame.slug_curve_count() > 0);
}

#[test]
fn vector_emoji_shapes_with_non_notdef_and_emits_slug_curves() {
    let Some((mut engine, _)) = load_engine_with_all_fonts() else {
        panic_free_fail("failed to load fonts");
        return;
    };
    let layout = engine.layout_card("🚀🔥", 300.0, &CardStyle::default());
    assert_eq!(layout.shaped_glyphs.len(), 2);
    assert!(
        layout.shaped_glyphs.iter().all(|g| g.glyph_id != 0),
        "expected non-.notdef glyph_id for 🚀🔥, got {:?}",
        layout
            .shaped_glyphs
            .iter()
            .map(|g| g.glyph_id)
            .collect::<Vec<_>>()
    );
    assert!(
        engine
            .create_styled_card(
                Rect::new(40.0, 40.0, 300.0, 120.0),
                "🚀🔥",
                CardStyle::default()
            )
            .is_ok()
    );
    let frame = engine.prepare_frame(Vec2::new(1000.0, 800.0));
    assert_eq!(
        frame.glyph_count(),
        2,
        "expected 2 GPU glyphs for 🚀🔥, got {}",
        frame.glyph_count()
    );
    assert!(
        frame.slug_curve_count() > 0,
        "expected > 0 Slug curves for vector emoji 🚀🔥"
    );
    assert_eq!(engine.needed_fallback_scripts(), 0);
}

#[test]
fn registered_extra_emoji_font_routes_generic_emoji_and_clears_needed_scripts() {
    let fallback_dir = assets_fonts_dir()
        .parent()
        .unwrap_or(&assets_fonts_dir())
        .join("fallback-fonts");
    let emoji_bytes = std::fs::read(fallback_dir.join("NotoEmoji-VariableFont_wght.ttf"))
        .expect("NotoEmoji-VariableFont_wght.ttf should exist in assets/fallback-fonts");
    let arabic_bytes = std::fs::read(fallback_dir.join("NotoSansArabic-Regular.ttf"))
        .expect("NotoSansArabic-Regular.ttf should exist in assets/fallback-fonts");
    let cjk_bytes = std::fs::read(fallback_dir.join("DroidSansFallbackFull.ttf"))
        .expect("DroidSansFallbackFull.ttf should exist in assets/fallback-fonts");

    assert_ne!(
        canvas_layout::detect_font_script_mask(&emoji_bytes) & canvas_layout::FALLBACK_SCRIPT_EMOJI,
        0
    );
    assert_ne!(
        canvas_layout::detect_font_script_mask(&arabic_bytes)
            & canvas_layout::FALLBACK_SCRIPT_ARABIC,
        0
    );
    assert_ne!(
        canvas_layout::detect_font_script_mask(&cjk_bytes) & canvas_layout::FALLBACK_SCRIPT_CJK,
        0
    );

    let mut shaper = canvas_layout::ParleyShaper::new();
    for entry in std::fs::read_dir(assets_fonts_dir()).expect("assets/fonts readable") {
        let path = entry.expect("dir entry").path();
        if path.extension().and_then(|e| e.to_str()) == Some("ttf") {
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            let bytes = std::fs::read(&path).expect("font bytes");
            let _ = shaper.register_voice_blob(stem, parley::fontique::Blob::from(bytes));
        }
    }
    assert!(shaper.register_voice_blob(
        "NotoEmoji-VariableFont_wght",
        parley::fontique::Blob::from(emoji_bytes),
    ));
    let laid = canvas_layout::layout_card_styled_with_context(
        "🚀🔥",
        300.0,
        &CardStyle::default(),
        Some(&mut shaper),
        &RatexMathLayouter,
    );
    assert_eq!(laid.shaped_glyphs.len(), 2);
    assert!(laid.shaped_glyphs.iter().all(|g| g.glyph_id != 0));
}
