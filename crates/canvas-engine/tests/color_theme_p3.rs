mod common;

use canvas_engine::{CanvasEngine, resolve_card_text_oklch};
use canvas_math::{LinearRgb, Oklch, Rect, Vec2, linear_srgb_to_linear_p3};
use canvas_schema::{Command, InkPointDelta, InkStroke, Node, NodeId, NodeKind};
use common::TestBoard;

fn ink_node(id: &str, color: Oklch) -> Node {
    Node::new(
        NodeId(id.to_owned()),
        Rect::new(0.0, 0.0, 120.0, 20.0),
        format!("a{id}"),
        NodeKind::Ink(InkStroke::new(
            Vec2::new(10.0, 10.0),
            0,
            color,
            4.0,
            vec![
                InkPointDelta::new(0.0, 0.0, 0, 0.5, 0.0, 0.0),
                InkPointDelta::new(100.0, 0.0, 16, 0.5, 0.0, 0.0),
            ],
        )),
    )
}

fn first_ink_rgb(engine: &CanvasEngine) -> Option<(f32, f32, f32)> {
    match engine.scratch().ink_floats() {
        [_, _, _, _, r, g, b, ..] => Some((*r, *g, *b)),
        _ => None,
    }
}

#[test]
fn ink_strokes_adapt_perceptually_across_light_and_dark_themes() {
    let mut board = TestBoard::new("theme-ink");
    let black = Oklch::new(0.0, 0.0, 0.0, 1.0);
    let white = Oklch::new(1.0, 0.0, 0.0, 1.0);
    board
        .dispatch(&Command::replace(
            Vec::new(),
            vec![ink_node("black", black)],
        ))
        .unwrap();

    board.is_dark = false;
    let _ = board.prepare_frame(Vec2::new(800.0, 600.0));
    let light_rgb = first_ink_rgb(&board).expect("packed ink segment");
    assert!(light_rgb.0 < 0.01 && light_rgb.1 < 0.01 && light_rgb.2 < 0.01);

    board.is_dark = true;
    let _ = board.prepare_frame(Vec2::new(800.0, 600.0));
    let dark_rgb = first_ink_rgb(&board).expect("packed ink segment");
    assert!(dark_rgb.0 > 0.99 && dark_rgb.1 > 0.99 && dark_rgb.2 > 0.99);

    board.is_dark = false;
    let _ = board.prepare_frame(Vec2::new(800.0, 600.0));
    let back_light = first_ink_rgb(&board).expect("packed ink segment");
    assert!(back_light.0 < 0.01 && back_light.1 < 0.01 && back_light.2 < 0.01);

    board
        .dispatch(&Command::replace(
            vec![NodeId("black".to_owned())],
            vec![ink_node("white", white)],
        ))
        .unwrap();
    board.is_dark = false;
    let _ = board.prepare_frame(Vec2::new(800.0, 600.0));
    let w_light = first_ink_rgb(&board).expect("white ink segment");
    assert!(w_light.0 > 0.99 && w_light.1 > 0.99 && w_light.2 > 0.99);

    board.is_dark = true;
    let _ = board.prepare_frame(Vec2::new(800.0, 600.0));
    let w_dark = first_ink_rgb(&board).expect("inverted white ink segment");
    assert!(w_dark.0 < 0.01 && w_dark.1 < 0.01 && w_dark.2 < 0.01);
}

#[test]
fn packed_ink_colors_never_exceed_display_p3_sdr_bounds() {
    let mut board = TestBoard::new("p3-ink");
    let mut nodes = Vec::new();
    for li in 0_u8..=5 {
        for hi in 0_u8..12 {
            nodes.push(ink_node(
                &format!("s-{li}-{hi}"),
                Oklch::new(f32::from(li) * 0.2, 0.45, f32::from(hi) * 30.0, 1.0),
            ));
        }
    }
    board
        .dispatch(&Command::replace(Vec::new(), nodes))
        .unwrap();

    for is_dark in [false, true] {
        board.is_dark = is_dark;
        let _ = board.prepare_frame(Vec2::new(800.0, 600.0));
        let floats = board.scratch().ink_floats();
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
    assert!(resolve_card_text_oklch(None, Some(black), false).l < 0.01);
    assert!(resolve_card_text_oklch(None, Some(black), true).l > 0.99);
}
