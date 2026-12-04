mod common;
use canvas_layout::*;
use common::load_bundled_parley_shaper;

#[test]
fn ratex_adapter_handles_complex_latex_paths_and_math_alphas() {
    let layouter = RatexMathLayouter;

    let quad = layouter.layout_math(r"\frac{-b \pm \sqrt{b^2 - 4ac}}{2a}", true);
    assert!(!quad.is_fallback && !quad.glyphs.is_empty() && quad.rules.len() >= 2);
    assert!(quad.spoken_label.contains("fraction") && quad.math_ml.contains("<mfrac>"));

    let tall_sqrt = layouter.layout_math(
        r"\sqrt{\begin{pmatrix} a \\ b \\ c \\ d \\ e \end{pmatrix}}",
        true,
    );
    assert!(!tall_sqrt.is_fallback && !tall_sqrt.paths.is_empty());

    let mat = layouter.layout_math(
        r"\int_0^\infty \begin{pmatrix} a & b \\ c & d \\ e & f \end{pmatrix} dx",
        true,
    );
    assert!(!mat.is_fallback && !mat.glyphs.is_empty() && !mat.paths.is_empty());

    let alpha = layouter.layout_math("\u{1D400} \u{1D538}", false);
    assert!(!alpha.is_fallback);
    assert!(
        alpha
            .glyphs
            .iter()
            .any(|g| g.char_code == 0x1D400 && g.mapped_char == 'A')
    );
    assert!(
        alpha
            .glyphs
            .iter()
            .any(|g| g.char_code == 0x1D538 && g.mapped_char == 'A')
    );
}

#[test]
fn ratex_adapter_handles_open_strokes_rects_and_malformed_fallback() {
    let layouter = RatexMathLayouter;

    let open_paths =
        layouter.layout_math(r"\oiint \angl{45} \cancel{x} \colorbox{yellow}{y}", true);
    assert!(!open_paths.is_fallback);
    assert!(!open_paths.strokes.is_empty());
    assert!(!open_paths.rects.is_empty());

    let malformed = layouter.layout_math(r"\frac{x", false);
    assert!(malformed.is_fallback && malformed.runs.len() == 1);
    let empty = layouter.layout_math("   ", false);
    assert!(empty.is_fallback);
}

#[test]
fn ratex_rejected_commands_emit_error_fallback_pill_and_glyphs() {
    use canvas_schema::CardStyle;

    let layouter = RatexMathLayouter;
    let mut shaper = load_bundled_parley_shaper();

    for bad in [r"\boguscommand", r"\unknowncmd{x}", r"\left(", r"\frac{x"] {
        let laid = layouter.layout_math(bad, false);
        assert!(laid.is_fallback, "{bad} must set is_fallback=true");
        assert_eq!(laid.runs.len(), 1, "{bad} must emit fallback mono run");
        assert!(laid.runs.first().is_some_and(|r| r.is_mono));
        assert!(!laid.spoken_label.is_empty());
        assert!(!laid.math_ml.is_empty());

        let scaled = layouter.layout_math_sized(bad, false, 28.0);
        assert!(scaled.is_fallback);
        assert!(scaled.width > laid.width && scaled.height > laid.height);

        let card_md = format!("Inline ${bad}$ and display:\n\n$${bad}$$");
        let card = layout_card_styled_with_context(
            &card_md,
            320.0,
            &CardStyle::default(),
            Some(&mut shaper),
            &layouter,
        );
        assert!(card.pills.iter().filter(|p| p.is_error).count() >= 2);
        assert!(
            card.runs
                .iter()
                .filter(|r| r.kind == RunKind::MathFallback)
                .count()
                >= 2
        );
        assert!(
            !card.shaped_glyphs.is_empty(),
            "{bad} must emit pill glyphs"
        );
    }
}

#[test]
fn ratex_maps_representative_smp_math_alphanumerics_to_bmp_katex_glyphs() {
    let layouter = RatexMathLayouter;
    let samples = [
        0x1D4D0_u32, // Bold Script A
        0x1D6A8_u32, // Bold Greek Alpha
        0x1D6C2_u32, // Bold Greek alpha
        0x1D6FC_u32, // Italic Greek alpha
        0x1D7D8_u32, // Double-struck 0
    ];
    for cp in samples {
        let ch = char::from_u32(cp).unwrap();
        let laid = layouter.layout_math(&ch.to_string(), false);
        assert!(!laid.is_fallback, "U+{cp:X} fell back");
        assert!(
            laid.glyphs
                .iter()
                .any(|g| g.char_code == cp && u32::from(g.mapped_char) < 0x1D400),
            "U+{cp:X} remained unmapped: {:?}",
            laid.glyphs
        );
    }
}
