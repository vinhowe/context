use super::*;
use canvas_schema::{EphemeralDraft, EphemeralScene, InkStroke};

fn peer(id: &str, cursor: Option<Vec2>) -> PeerPresence {
    let mut p = PeerPresence::resting(
        ClientId(id.to_owned()),
        id.to_owned(),
        ClientKind::Web,
        200.0,
    );
    p.cursor = cursor;
    "ink".clone_into(&mut p.tool);
    p
}

#[test]
fn first_appearance_snaps_without_flying_in_from_origin() {
    let mut tracker = PeerTracker::default();
    tracker.apply_peers(
        vec![peer("p1", Some(Vec2::new(500.0, 300.0)))],
        &ClientId("me".to_owned()),
        None,
    );
    let screen = tracker.project_screen(Camera::default());
    assert_eq!(screen.len(), 1);
    assert_eq!(screen[0].screen_x, Some(500.0));
    assert_eq!(screen[0].screen_y, Some(300.0));
    assert_eq!(tracker.step(1.0 / 60.0), PresenceStep::default());
}

#[test]
fn critically_damped_spring_converges_monotonically_without_overshoot_and_settles() {
    let mut tracker = PeerTracker::default();
    let me = ClientId("me".to_owned());
    tracker.apply_peers(vec![peer("p1", Some(Vec2::new(0.0, 0.0)))], &me, None);
    tracker.apply_peers(vec![peer("p1", Some(Vec2::new(100.0, 0.0)))], &me, None);

    let mut prev_x = 0.0_f64;
    for _ in 0..60 {
        let _ = tracker.step(1.0 / 120.0);
        let x = tracker.project_screen(Camera::default())[0]
            .screen_x
            .unwrap();
        assert!(x >= prev_x - 1e-9, "cursor moved backwards: {x} < {prev_x}");
        assert!(x <= 100.0 + 1e-6, "critically damped spring overshot: {x}");
        prev_x = x;
    }
    assert!((prev_x - 100.0).abs() < 0.25);
    assert!(!tracker.step(1.0 / 120.0).cursors_moved);
}

#[test]
fn remote_wet_ink_unspools_fractionally_and_settles() {
    let mut tracker = PeerTracker::default();
    let me = ClientId("me".to_owned());
    let mut p = peer("p1", Some(Vec2::new(50.0, 50.0)));
    p.ephemeral = Some(EphemeralScene {
        gesture_id: 1,
        poses: Vec::new(),
        draft: Some(EphemeralDraft::WetInk {
            stroke: InkStroke {
                origin: Vec2::new(0.0, 0.0),
                created_at_ms: 42,
                color: canvas_math::Oklch::new(0.5, 0.1, 240.0, 1.0),
                base_width: 4.0,
                ocr_text: None,
                ocr_confidence: None,
                ocr_lang: None,
                ocr_updated_at_ms: None,
                points: vec![
                    canvas_schema::InkPointDelta {
                        dx: 0.0,
                        dy: 0.0,
                        dt_ms: 0,
                        pressure: 0.5,
                        tilt_x: 0.0,
                        tilt_y: 0.0,
                    },
                    canvas_schema::InkPointDelta {
                        dx: 20.0,
                        dy: 0.0,
                        dt_ms: 10,
                        pressure: 0.5,
                        tilt_x: 0.0,
                        tilt_y: 0.0,
                    },
                    canvas_schema::InkPointDelta {
                        dx: 20.0,
                        dy: 0.0,
                        dt_ms: 10,
                        pressure: 0.5,
                        tilt_x: 0.0,
                        tilt_y: 0.0,
                    },
                    canvas_schema::InkPointDelta {
                        dx: 20.0,
                        dy: 0.0,
                        dt_ms: 10,
                        pressure: 0.5,
                        tilt_x: 0.0,
                        tilt_y: 0.0,
                    },
                ],
            },
        }),
        dimmed: Vec::new(),
    });
    tracker.apply_peers(vec![p], &me, None);
    let ResolvedDraft::WetInk {
        revealed: initial, ..
    } = tracker.remote_drafts().next().unwrap().1
    else {
        panic!("expected wet ink draft");
    };
    assert!((initial - 1.0).abs() < 1e-6);

    let first = tracker.step(1.0 / 120.0);
    assert!(first.scene_moved);
    let ResolvedDraft::WetInk { revealed: mid, .. } = tracker.remote_drafts().next().unwrap().1
    else {
        panic!("expected wet ink draft");
    };
    assert!(mid > 1.0 && mid < 4.0);

    for _ in 0..40 {
        let _ = tracker.step(1.0 / 120.0);
    }
    let ResolvedDraft::WetInk { revealed: end, .. } = tracker.remote_drafts().next().unwrap().1
    else {
        panic!("expected wet ink draft");
    };
    assert!((end - 4.0).abs() < 1e-6);
    assert!(!tracker.step(1.0 / 120.0).scene_moved);
}

#[test]
fn analytical_spring_is_framerate_independent_between_60hz_and_120hz() {
    let me = ClientId("me".to_owned());
    let mut t60 = PeerTracker::default();
    let mut t120 = PeerTracker::default();
    for t in [&mut t60, &mut t120] {
        t.apply_peers(vec![peer("p1", Some(Vec2::new(0.0, 0.0)))], &me, None);
        t.apply_peers(vec![peer("p1", Some(Vec2::new(200.0, 120.0)))], &me, None);
    }
    for _ in 0..6 {
        let _ = t60.step(1.0 / 60.0);
    }
    for _ in 0..12 {
        let _ = t120.step(1.0 / 120.0);
    }
    let p60 = t60.project_screen(Camera::default());
    let p120 = t120.project_screen(Camera::default());
    assert!((p60[0].screen_x.unwrap() - p120[0].screen_x.unwrap()).abs() < 1e-6);
    assert!((p60[0].screen_y.unwrap() - p120[0].screen_y.unwrap()).abs() < 1e-6);
}
