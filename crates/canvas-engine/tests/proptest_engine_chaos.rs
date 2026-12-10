use canvas_engine::{CanvasEngine, GpuFrame, KeyPress, ToolMode};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{BoardId, Command, InputEvent, Node, NodeId, NodeKind, StylusSample};
use canvas_sync::{TextCrdt, Utf16Splice};
use proptest::prelude::*;
use std::collections::BTreeMap;

const VP: Vec2 = Vec2::new(1280.0, 800.0);

fn cfg() -> ProptestConfig {
    ProptestConfig {
        cases: 128,
        failure_persistence: None,
        ..ProptestConfig::default()
    }
}

fn assert_frame_finite(frame: &GpuFrame<'_>, ctx: &str) {
    assert!(
        frame.zoom.is_finite() && frame.zoom > 0.0,
        "{ctx}: bad zoom {}",
        frame.zoom
    );
    assert!(
        frame.rect_floats.iter().all(|v| v.is_finite()),
        "{ctx}: non-finite rect_floats"
    );
    assert!(
        frame.ink_floats.iter().all(|v| v.is_finite()),
        "{ctx}: non-finite ink_floats"
    );
    assert!(
        frame.draw_ops.iter().all(|v| v.is_finite()),
        "{ctx}: non-finite draw_ops"
    );
    assert!(
        frame.glyph_floats.iter().all(|v| v.is_finite()),
        "{ctx}: non-finite glyph_floats"
    );
    assert!(
        frame.slug_curves.iter().all(|v| v.is_finite()),
        "{ctx}: non-finite slug_curves"
    );
    assert!(
        frame.image_quad_floats.iter().all(|v| v.is_finite()),
        "{ctx}: non-finite image_quad_floats"
    );
}

fn chaotic_f64() -> impl Strategy<Value = f64> {
    prop_oneof![
        4 => -5000.0_f64..=5000.0_f64,
        1 => Just(0.0_f64),
        1 => Just(-0.0_f64),
        1 => Just(1e-12_f64),
        1 => Just(1e12_f64),
        1 => Just(-1e12_f64),
        1 => Just(f64::NAN),
        1 => Just(f64::INFINITY),
        1 => Just(f64::NEG_INFINITY),
    ]
}

fn chaotic_vec2() -> impl Strategy<Value = Vec2> {
    (chaotic_f64(), chaotic_f64()).prop_map(|(x, y)| Vec2::new(x, y))
}

fn chaotic_f32() -> impl Strategy<Value = f32> {
    prop_oneof![
        3 => -10.0_f32..=10.0_f32,
        1 => Just(f32::NAN),
        1 => Just(f32::INFINITY),
        1 => Just(f32::NEG_INFINITY),
    ]
}

#[derive(Debug, Clone)]
enum ChaosStep {
    SetTool(u8),
    Pan(Vec2),
    Zoom(Vec2, f64),
    Down(Vec2, f32, u8, bool),
    Move(Vec2, f32, u8, bool),
    Up(Vec2, f32),
    Hover(Vec2, u8),
    Cancel,
    SetDpr(f64),
    PrepareFrame(Vec2),
    Key(u8),
    Undo,
    Redo,
}

fn chaos_step_strategy() -> impl Strategy<Value = ChaosStep> {
    prop_oneof![
        2 => (0_u8..9).prop_map(ChaosStep::SetTool),
        2 => chaotic_vec2().prop_map(ChaosStep::Pan),
        2 => (chaotic_vec2(), chaotic_f64()).prop_map(|(a, f)| ChaosStep::Zoom(a, f)),
        3 => (chaotic_vec2(), chaotic_f32(), 0_u8..16, any::<bool>())
            .prop_map(|(s, p, m, fp)| ChaosStep::Down(s, p, m, fp)),
        3 => (chaotic_vec2(), chaotic_f32(), 0_u8..16, any::<bool>())
            .prop_map(|(s, p, m, pred)| ChaosStep::Move(s, p, m, pred)),
        2 => (chaotic_vec2(), chaotic_f32()).prop_map(|(s, p)| ChaosStep::Up(s, p)),
        2 => (chaotic_vec2(), 0_u8..16).prop_map(|(s, m)| ChaosStep::Hover(s, m)),
        1 => Just(ChaosStep::Cancel),
        1 => chaotic_f64().prop_map(ChaosStep::SetDpr),
        2 => chaotic_vec2().prop_map(ChaosStep::PrepareFrame),
        2 => (0_u8..8).prop_map(ChaosStep::Key),
        1 => Just(ChaosStep::Undo),
        1 => Just(ChaosStep::Redo),
    ]
}

const CHAOS_TOOLS: &[ToolMode] = &[
    ToolMode::Select,
    ToolMode::Hand,
    ToolMode::Text,
    ToolMode::Card,
    ToolMode::Ink,
    ToolMode::Eraser,
    ToolMode::Lasso,
    ToolMode::Section,
    ToolMode::Connector,
];

const CHAOS_KEYS: &[&str] = &[
    "Escape",
    "Backspace",
    "KeyV",
    "KeyP",
    "KeyE",
    "KeyA",
    "ArrowLeft",
    "Enter",
];

fn make_sample(screen: Vec2, ts: i64, pressure: f32, is_predicted: bool) -> StylusSample {
    StylusSample {
        screen,
        timestamp_ms: ts,
        pressure,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted,
    }
}

fn apply_chaos_step(engine: &mut CanvasEngine, step: &ChaosStep, ts: i64) {
    match step {
        ChaosStep::SetTool(i) => {
            if let Some(&mode) = CHAOS_TOOLS.get(usize::from(*i) % CHAOS_TOOLS.len()) {
                engine.set_tool_mode(mode);
            }
        }
        ChaosStep::Pan(delta) => engine.handle_input(&InputEvent::Pan { delta: *delta }),
        ChaosStep::Zoom(anchor, factor) => engine.handle_input(&InputEvent::Zoom {
            screen_anchor: *anchor,
            factor: *factor,
        }),
        ChaosStep::Down(screen, pressure, mods, force_pan) => {
            engine.pointer_down_unified(
                make_sample(*screen, ts, *pressure, false),
                *mods,
                *force_pan,
            );
        }
        ChaosStep::Move(screen, pressure, mods, is_predicted) => {
            engine
                .pointer_move_unified(&[make_sample(*screen, ts, *pressure, *is_predicted)], *mods);
        }
        ChaosStep::Up(screen, pressure) => {
            engine.pointer_up_unified(make_sample(*screen, ts, *pressure, false));
        }
        ChaosStep::Hover(screen, mods) => engine.pointer_hover_unified_mods(*screen, *mods),
        ChaosStep::Cancel => engine.handle_input(&InputEvent::PointerCancel),
        ChaosStep::SetDpr(dpr) => engine.set_dpr(*dpr),
        ChaosStep::PrepareFrame(vp) => {
            let frame = engine.prepare_frame(*vp);
            assert_frame_finite(&frame, "chaos prepare_frame");
        }
        ChaosStep::Key(i) => {
            if let Some(&code) = CHAOS_KEYS.get(usize::from(*i) % CHAOS_KEYS.len()) {
                let press = KeyPress {
                    key: "",
                    code,
                    mods: 0,
                    now_ms: ts,
                };
                let _ = engine.handle_key_down(&press, VP);
            }
        }
        ChaosStep::Undo => {
            let _ = engine.undo();
        }
        ChaosStep::Redo => {
            let _ = engine.redo();
        }
    }
}

fn utf16_splice_model(text: &str, start: usize, del_len: usize, insert: &str) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let len = units.len();
    let s = start.min(len);
    let e = s.saturating_add(del_len).min(len);
    let align_left = |idx: usize| -> usize {
        if idx > 0
            && units
                .get(idx)
                .is_some_and(|u| (0xDC00..=0xDFFF).contains(u))
        {
            idx - 1
        } else {
            idx
        }
    };
    let s_ok = align_left(s);
    let e_ok = align_left(e).max(s_ok);
    let mut out = Vec::with_capacity(s_ok + insert.encode_utf16().count() + (len - e_ok));
    if let Some(prefix) = units.get(..s_ok) {
        out.extend_from_slice(prefix);
    }
    out.extend(insert.encode_utf16());
    if let Some(suffix) = units.get(e_ok..) {
        out.extend_from_slice(suffix);
    }
    String::from_utf16_lossy(&out)
}

proptest! {
    #![proptest_config(cfg())]

    #[test]
    fn adversarial_input_and_extreme_camera_never_panics_or_emits_nan(
        steps in prop::collection::vec(chaos_step_strategy(), 1..32),
    ) {
        let mut engine = CanvasEngine::new(BoardId("prop-chaos".to_owned()));
        let _ = engine.create_card(Rect::new(100.0, 100.0, 180.0, 100.0), "Target");
        let section = Node {
            id: NodeId("s0".to_owned()),
            parent: None,
            bounds: Rect::new(50.0, 50.0, 360.0, 260.0),
            rotation_rad: 0.0,
            z_order: "000001".to_owned(),
            kind: NodeKind::Section {
                title: "S".to_owned(),
                fill: Oklch::new(0.6, 0.08, 200.0, 0.16),
                is_hidden: false,
            },
            extra: BTreeMap::new(),
        };
        let _ = engine.dispatch(&Command::CreateNode { node: section, agent_turn: None });

        for (i, step) in steps.iter().enumerate() {
            let ts = i64::try_from(i).unwrap_or(0) * 16 + 10;
            apply_chaos_step(&mut engine, step, ts);
            prop_assert!(engine.camera.origin.is_finite(), "non-finite origin after {:?}", step);
            prop_assert!(
                engine.camera.zoom.is_finite() && engine.camera.zoom > 0.0,
                "invalid zoom {} after {:?}",
                engine.camera.zoom,
                step
            );
            prop_assert!(
                engine.check_invariants().is_ok(),
                "invariant broken after {:?}: {:?}",
                step,
                engine.check_invariants().err()
            );
        }

        let frame = engine.prepare_frame(VP);
        assert_frame_finite(&frame, "post-chaos final frame");
    }

    #[test]
    fn utf16_text_splices_preserve_valid_unicode_and_finite_layout(
        splices in prop::collection::vec(
            (0_usize..24, 0_usize..12, prop::sample::select(vec!["", "a", "🦀", "👨‍👩‍👧‍👦", "e\u{0301}", "你好\nمرحبا"])),
            1..16
        ),
    ) {
        let mut engine = CanvasEngine::new(BoardId("prop-utf16".to_owned()));
        let cid = engine.create_card(Rect::new(0.0, 0.0, 220.0, 140.0), "Hi 🦀 e\u{0301}").expect("card");
        let _ = engine.begin_editing_node(&cid);

        for (start, del_len, insert) in splices {
            let prev = engine.sync.text.get_text(&cid.0);
            let _ = engine.apply_text_splice(
                &cid,
                &Utf16Splice {
                    utf16_start: start,
                    utf16_delete_len: del_len,
                    insert_text: insert.to_owned(),
                },
                start.saturating_add(insert.encode_utf16().count()),
            );
            let actual = engine.sync.text.get_text(&cid.0);
            // Verify valid UTF-8 and compare exact model whenever start & end fall on scalar boundaries.
            let units: Vec<u16> = prev.encode_utf16().collect();
            let s = start.min(units.len());
            let e = s.saturating_add(del_len).min(units.len());
            let on_boundary = (s == units.len() || !(0xDC00..=0xDFFF).contains(&units[s]))
                && (e == units.len() || !(0xDC00..=0xDFFF).contains(&units[e]));
            if on_boundary {
                let expected = utf16_splice_model(&prev, start, del_len, insert);
                prop_assert_eq!(actual, expected);
            }
            let frame = engine.prepare_frame(VP);
            assert_frame_finite(&frame, "utf16 splice frame");
        }
        engine.end_editing();
        prop_assert!(engine.check_invariants().is_ok());
    }
}
