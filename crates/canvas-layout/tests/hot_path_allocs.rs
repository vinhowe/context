use canvas_layout::{CardLayout, ParleyShaper, RatexMathLayouter, layout_card_styled_with_context};
use canvas_schema::{CardChrome, CardStyle, TextAlign, TextFont, TextSizing};
use parley::fontique::Blob;
use std::path::Path;
use std::sync::Arc;

fn load_bundled_shaper() -> ParleyShaper {
    let mut shaper = ParleyShaper::new();
    let fonts_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/fonts");
    if let Ok(entries) = std::fs::read_dir(fonts_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("ttf"))
                && let Some(name) = path.file_name().and_then(|n| n.to_str())
                && let Ok(bytes) = std::fs::read(&path)
            {
                let _ = shaper.register_voice_blob(name, Blob::new(Arc::new(bytes)));
            }
        }
    }
    shaper
}

#[test]
fn variable_font_shaped_glyphs_use_inline_normalized_coords_without_heap_alloc() {
    let mut shaper = load_bundled_shaper();
    let math = RatexMathLayouter;
    let md = "# Variable Font Heading\n\nRegular **bold** *italic* prose with `inline_code()` and $E = mc^2$.";

    for font in [TextFont::Sans, TextFont::Rounded, TextFont::Serif] {
        let style = CardStyle {
            chrome: CardChrome::Card,
            sizing: TextSizing::AutoHeight,
            align: TextAlign::Left,
            font,
            base_font_size: 16.0,
            text_color: None,
            ..CardStyle::default()
        };
        let laid = layout_card_styled_with_context(md, 360.0, &style, Some(&mut shaper), &math);
        assert!(
            !laid.shaped_glyphs.is_empty(),
            "{font:?} should emit glyphs"
        );
        for g in &laid.shaped_glyphs {
            assert!(
                g.normalized_coords.is_inline(),
                "{font:?} glyph coords should stay inline without heap allocation"
            );
        }
    }
}

#[test]
fn repeated_parley_and_markdown_layouts_reuse_scratch_deterministically() {
    let mut shaper = load_bundled_shaper();
    let math = RatexMathLayouter;
    let style = CardStyle::default();
    let samples = [
        "Plain prose without any dollar signs at all, wrapping across several words cleanly.",
        "Price is \\$42 and inline math $\\frac{a+b}{c}$ plus `let x = 1;` in one paragraph.\n\n- First bullet\n- Second bullet",
        "$$\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}$$\n\nTrailing prose paragraph.",
    ];

    let first_pass: Vec<CardLayout> = samples
        .iter()
        .map(|md| layout_card_styled_with_context(md, 280.0, &style, Some(&mut shaper), &math))
        .collect();
    let second_pass: Vec<CardLayout> = samples
        .iter()
        .map(|md| layout_card_styled_with_context(md, 280.0, &style, Some(&mut shaper), &math))
        .collect();

    assert_eq!(first_pass, second_pass);
    assert!(first_pass.first().is_some_and(|l| !l.runs.is_empty()));
    assert!(
        first_pass
            .get(1)
            .is_some_and(|l| l.spoken_text.contains("$42") && !l.math_glyphs.is_empty())
    );
}
