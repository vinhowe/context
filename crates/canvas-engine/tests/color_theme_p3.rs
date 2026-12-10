use canvas_engine::{CanvasEngine, resolve_card_text_oklch};
use canvas_math::{LinearRgb, Oklch, Rect, Vec2, linear_srgb_to_linear_p3};
use canvas_schema::{BoardId, Command, InkPointDelta, InkStroke, Node, NodeId, NodeKind};
use std::collections::BTreeMap;

fn ink_node(id: &str, color: Oklch) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 120.0, 20.0),
        rotation_rad: 0.0,
        z_order: format!("a{id}"),
        kind: NodeKind::Ink(InkStroke {
            origin: Vec2::new(10.0, 10.0),
            created_at_ms: 0,
            color,
            base_width: 4.0,
            points: vec![
                InkPointDelta {
                    dx: 0.0,
                    dy: 0.0,
                    dt_ms: 0,
                    pressure: 0.5,
                    tilt_x: 0.0,
                    tilt_y: 0.0,
                },
                InkPointDelta {
                    dx: 100.0,
                    dy: 0.0,
                    dt_ms: 16,
                    pressure: 0.5,
                    tilt_x: 0.0,
                    tilt_y: 0.0,
                },
            ],
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
        }),
        extra: BTreeMap::new(),
    }
}

fn first_ink_rgb(engine: &CanvasEngine) -> Option<(f32, f32, f32)> {
    let floats = engine.scratch().ink_floats();
    match floats {
        [_, _, _, _, r, g, b, ..] => Some((*r, *g, *b)),
        _ => None,
    }
}

#[test]
fn ink_strokes_adapt_perceptually_across_light_and_dark_themes() {
    let mut engine = CanvasEngine::new(BoardId("theme-ink".to_owned()));
    let black = Oklch::new(0.0, 0.0, 0.0, 1.0);
    let white = Oklch::new(1.0, 0.0, 0.0, 1.0);
    assert!(
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: vec![ink_node("black", black)],
                agent_turn: None,
            })
            .is_ok()
    );

    // Light mode: canonical black renders near 0.0.
    engine.is_dark = false;
    let _ = engine.prepare_frame(Vec2::new(800.0, 600.0));
    let light_rgb = first_ink_rgb(&engine).expect("expected packed ink segment");
    assert!(light_rgb.0 < 0.01 && light_rgb.1 < 0.01 && light_rgb.2 < 0.01);

    // Dark mode: InkTessCache invalidates and canonical black inverts to white (~1.0).
    engine.is_dark = true;
    let _ = engine.prepare_frame(Vec2::new(800.0, 600.0));
    let dark_rgb = first_ink_rgb(&engine).expect("expected packed ink segment");
    assert!(dark_rgb.0 > 0.99 && dark_rgb.1 > 0.99 && dark_rgb.2 > 0.99);

    // Switching back to light mode restores black (~0.0).
    engine.is_dark = false;
    let _ = engine.prepare_frame(Vec2::new(800.0, 600.0));
    let back_light = first_ink_rgb(&engine).expect("expected packed ink segment");
    assert!(back_light.0 < 0.01 && back_light.1 < 0.01 && back_light.2 < 0.01);

    // Canonical white renders white in light mode and inverts to black in dark mode.
    assert!(
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: vec![NodeId("black".to_owned())],
                insert: vec![ink_node("white", white)],
                agent_turn: None,
            })
            .is_ok()
    );
    engine.is_dark = false;
    let _ = engine.prepare_frame(Vec2::new(800.0, 600.0));
    let w_light = first_ink_rgb(&engine).expect("expected white ink segment");
    assert!(w_light.0 > 0.99 && w_light.1 > 0.99 && w_light.2 > 0.99);

    engine.is_dark = true;
    let _ = engine.prepare_frame(Vec2::new(800.0, 600.0));
    let w_dark = first_ink_rgb(&engine).expect("expected inverted white ink segment");
    assert!(w_dark.0 < 0.01 && w_dark.1 < 0.01 && w_dark.2 < 0.01);
}

#[test]
fn packed_ink_colors_never_exceed_display_p3_sdr_bounds() {
    let mut engine = CanvasEngine::new(BoardId("p3-ink".to_owned()));
    let mut nodes = Vec::new();
    for li in 0_u8..=5 {
        let l = f32::from(li) * 0.2;
        for hi in 0_u8..12 {
            let h = f32::from(hi) * 30.0;
            nodes.push(ink_node(
                &format!("s-{li}-{hi}"),
                Oklch::new(l, 0.45, h, 1.0),
            ));
        }
    }
    assert!(
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: nodes,
                agent_turn: None,
            })
            .is_ok()
    );

    for is_dark in [false, true] {
        engine.is_dark = is_dark;
        let _ = engine.prepare_frame(Vec2::new(800.0, 600.0));
        let floats = engine.scratch().ink_floats();
        assert!(!floats.is_empty());
        for seg in floats.chunks_exact(12) {
            let [_, _, _, _, r, g, b, a, ..] = *seg else {
                continue;
            };
            let p3 = linear_srgb_to_linear_p3(LinearRgb { r, g, b, a });
            for ch in p3 {
                assert!(
                    ch.is_finite() && (-1e-4..=1.0 + 1e-4).contains(&ch),
                    "ink P3 channel out of [0, 1] (is_dark={is_dark}): {p3:?} from rgb=({r},{g},{b})"
                );
            }
        }
    }
}

#[test]
fn explicit_card_text_color_adapts_for_dark_mode() {
    let black = Oklch::new(0.0, 0.0, 0.0, 1.0);
    let on_light = resolve_card_text_oklch(None, Some(black), false);
    let on_dark = resolve_card_text_oklch(None, Some(black), true);
    assert!(on_light.l < 0.01);
    assert!(on_dark.l > 0.99);
}
