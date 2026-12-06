//! Kani bounded symbolic proofs for `canvas-sync` core primitives:
//! - `compute_detached_pos`: finite connector detachment geometry on all valid rects & arbitrary anchors
//! - `parse_canv1_header`: panic-free, sound `CANV1` binary snapshot header/version/length validation

use crate::snapshot_bin::parse_canv1_header;
use crate::{compute_detached_pos, parent_chain_reaches_cycle_or_dangling, repair_parent_indices};
use canvas_math::{Rect, Vec2};

#[kani::proof]
#[kani::unwind(6)]
fn proof_parent_repair_eliminates_all_cycles_and_is_idempotent() {
    let mut parents: [Option<usize>; 4] = [None; 4];
    for slot in &mut parents {
        let raw: u8 = kani::any();
        *slot = match raw % 6 {
            0 => None,
            1 => Some(0),
            2 => Some(1),
            3 => Some(2),
            4 => Some(3),
            _ => Some(99), // dangling external parent
        };
    }

    let _ = repair_parent_indices(&mut parents);
    for i in 0..parents.len() {
        assert!(!parent_chain_reaches_cycle_or_dangling(&parents, i));
    }

    // Strict idempotence: repair(repair(parents)) == repair(parents) with zero changes.
    let snapshot = parents;
    let changed_again = repair_parent_indices(&mut parents);
    assert!(!changed_again);
    assert_eq!(parents, snapshot);
}

#[kani::proof]
fn proof_compute_detached_pos_always_finite_on_valid_rect() {
    let rect = Rect::new(kani::any(), kani::any(), kani::any(), kani::any());
    kani::assume(rect.is_valid());
    let anchor = Vec2::new(kani::any(), kani::any());
    let pos = compute_detached_pos(rect, anchor);
    assert!(pos.is_finite());
}

#[kani::proof]
#[kani::unwind(14)]
fn proof_canv1_header_parser_panic_free_and_sound() {
    let buf: [u8; 12] = kani::any();
    let len: usize = kani::any();
    kani::assume(len <= buf.len());
    let Some(slice) = buf.get(..len) else {
        return;
    };
    match parse_canv1_header(slice) {
        Ok((payload, declared_len)) => {
            assert!(len >= 9);
            assert_eq!(slice.get(..4), Some(&b"CANV"[..]));
            assert_eq!(slice.get(4), Some(&1u8));
            assert_eq!(payload.len(), len - 5);
            assert!(declared_len <= 128 * 1024 * 1024);
        }
        Err(_) => {
            let valid_header = len >= 9
                && slice.get(..4) == Some(&b"CANV"[..])
                && slice.get(4) == Some(&1u8)
                && match slice.get(5..9) {
                    Some(&[b0, b1, b2, b3]) => {
                        (u32::from_le_bytes([b0, b1, b2, b3]) as usize) <= 128 * 1024 * 1024
                    }
                    _ => false,
                };
            assert!(!valid_header);
        }
    }
}
