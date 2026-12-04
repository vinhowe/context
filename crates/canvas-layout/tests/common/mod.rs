use canvas_layout::*;

#[expect(
    clippy::unwrap_used,
    reason = "test fixture loader panics if bundled font assets are missing"
)]
pub fn load_bundled_parley_shaper() -> ParleyShaper {
    let mut shaper = ParleyShaper::new();
    let fonts_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("assets")
        .join("fonts");
    let mut entries: Vec<_> = std::fs::read_dir(&fonts_dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.extension()
                .and_then(|s| s.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("ttf"))
        })
        .collect();
    entries.sort();
    assert_eq!(entries.len(), 34, "expected 14 voice + 20 KaTeX .ttf fonts");
    for path in entries {
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        let blob = parley::fontique::Blob::from(bytes);
        let registered = shaper.register_voice_blob(stem, blob);
        assert_eq!(registered, !is_math_font_key(stem), "{stem}");
    }
    shaper
}

#[allow(dead_code, reason = "shared across integration test targets")]
pub fn assert_glyph_boxes_hit_test(laid: &CardLayout, markdown: &str, label: &str) {
    assert!(
        laid.glyph_boxes
            .iter()
            .all(|gb| gb.byte_start < gb.byte_end),
        "{label} emitted zero-length SourceGlyphBox"
    );
    for gb in &laid.glyph_boxes {
        let cx = gb.rect.x + gb.rect.width * 0.5;
        let cy = gb.rect.y + gb.rect.height * 0.5;
        let hit = laid.hit_test_utf16(markdown, cx, cy);
        let u16_s = markdown
            .get(..gb.byte_start)
            .map_or(0, |s| s.encode_utf16().count());
        let u16_e = markdown
            .get(..gb.byte_end)
            .map_or(u16_s, |s| s.encode_utf16().count());
        assert!(
            (u16_s..=u16_e).contains(&hit),
            "{label} hit {hit} outside [{u16_s}, {u16_e}] for {:?}",
            markdown.get(gb.byte_start..gb.byte_end)
        );
    }
}
