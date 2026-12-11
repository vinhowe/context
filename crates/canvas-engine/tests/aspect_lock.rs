#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "integration test assertions"
)]

mod common;

use canvas_engine::{ActionId, InvocationSource, PropertyState, ResizeHandle};
use canvas_math::{Rect, Vec2};
use canvas_schema::{BlobHash, MediaFrame, MediaSource};
use common::{TestBoard, make_media_source, sample_p};

fn drag_se_handle(board: &mut TestBoard, dx: f64, dy: f64, mods: u8) -> Rect {
    let overlay = board.selection_overlay();
    let handle = overlay
        .handles
        .iter()
        .find(|h| h.kind == ResizeHandle::Se)
        .expect("SE handle present");
    let start = Vec2::new(handle.x, handle.y);
    let end = Vec2::new(start.x + dx, start.y + dy);
    board.pointer_down_unified(sample_p(start.x, start.y, 10, 0.5), mods, false);
    board.pointer_move_unified(&[sample_p(end.x, end.y, 20, 0.5)], mods);
    board.pointer_up_unified(sample_p(end.x, end.y, 30, 0.5));
    let id = board.selection.iter().next().unwrap().clone();
    board.bounds(&id)
}

#[test]
fn media_images_and_pdfs_default_aspect_locked_and_can_toggle_free_stretch() {
    let mut board = TestBoard::new("aspect-media-default");
    let img_id = board.add_media(
        "img1",
        Rect::new(100.0, 100.0, 200.0, 100.0),
        "aimg1",
        false,
    );
    let pdf_id = board.insert(make_media_source(
        "pdf1",
        Rect::new(400.0, 100.0, 150.0, 200.0),
        "apdf1",
        MediaSource::PdfPage {
            blob: BlobHash("1".repeat(64)),
            page_index: 0,
        },
        false,
        None,
        MediaFrame::None,
    ));

    // Both Image and PDF default aspect-locked without Shift.
    assert!(board.node(&img_id).is_aspect_locked());
    assert!(board.node(&pdf_id).is_aspect_locked());

    board.selection.insert(img_id.clone());
    assert_eq!(
        board.selection_overlay().active_aspect_lock,
        Some(PropertyState::Same(true))
    );

    // Drag SE asymmetrically WITHOUT Shift -> preserves 2:1 aspect ratio.
    let locked_bounds = drag_se_handle(&mut board, 100.0, 10.0, 0);
    let ratio = locked_bounds.width / locked_bounds.height;
    assert!(
        (ratio - 2.0).abs() < 1e-3,
        "expected 2:1 ratio, got {locked_bounds:?}"
    );

    // Toggle aspect lock OFF -> now free-stretches without Shift.
    board.execute_action_with_source(
        ActionId::ToggleAspectLock,
        Vec2::new(1024.0, 768.0),
        InvocationSource::Menu,
    );
    assert!(!board.node(&img_id).is_aspect_locked());
    assert_eq!(
        board.selection_overlay().active_aspect_lock,
        Some(PropertyState::Same(false))
    );

    let free_bounds = drag_se_handle(&mut board, 100.0, 10.0, 0);
    let free_ratio = free_bounds.width / free_bounds.height;
    assert!(
        (free_ratio - 2.0).abs() > 0.2,
        "expected free stretch after unlock, got {free_bounds:?}"
    );

    // Undo restores aspect lock cleanly.
    board.undo(); // undo resize
    board.undo(); // undo toggle_aspect_lock
    assert!(board.node(&img_id).is_aspect_locked());
}

#[test]
fn non_media_nodes_default_unlocked_and_can_be_toggled_locked() {
    let mut board = TestBoard::new("aspect-card-toggle");
    let section_id = board.add_section(
        "sec1",
        Rect::new(100.0, 100.0, 200.0, 200.0),
        "Region",
        "asec1",
    );
    board.selection.insert(section_id.clone());

    assert!(!board.node(&section_id).is_aspect_locked());
    assert_eq!(
        board.selection_overlay().active_aspect_lock,
        Some(PropertyState::Same(false))
    );

    // Free resize by default on Section.
    let free_b = drag_se_handle(&mut board, 120.0, 20.0, 0);
    assert!((free_b.width - 320.0).abs() < 1e-3);
    assert!((free_b.height - 220.0).abs() < 1e-3);

    // Toggle aspect lock ON on Section -> preserves current ratio without Shift.
    board.execute_action_with_source(
        ActionId::ToggleAspectLock,
        Vec2::new(1024.0, 768.0),
        InvocationSource::Menu,
    );
    assert!(board.node(&section_id).is_aspect_locked());
    let before_ratio = free_b.width / free_b.height;
    let locked_b = drag_se_handle(&mut board, 80.0, 10.0, 0);
    let after_ratio = locked_b.width / locked_b.height;
    assert!(
        (after_ratio - before_ratio).abs() < 1e-2,
        "expected ratio {before_ratio} preserved, got {after_ratio} ({locked_b:?})"
    );
}
