use canvas_layout::{
    CardLayout, LayoutRun, RunKind, baseline_from_top_for_font, layout_card_markdown,
    layout_card_styled,
};
use canvas_schema::{CardChrome, CardStyle, TextAlign, TextFont, TextSizing};

fn assert_no_pairwise_2d_overlap(layout: &CardLayout, context: &str) {
    for (i, a) in layout.runs.iter().enumerate() {
        assert!(
            a.x >= -0.01,
            "{context}: run {:?} has negative x={:.2}",
            a.text,
            a.x
        );
        assert!(
            a.y + a.height <= layout.size_height + 0.01,
            "{context}: run {:?} bottom {:.2} exceeds card height {:.2}",
            a.text,
            a.y + a.height,
            layout.size_height
        );
        for b in layout.runs.iter().skip(i + 1) {
            let x_overlap = a.x + a.width > b.x + 0.05 && b.x + b.width > a.x + 0.05;
            let y_overlap = a.y + a.height > b.y + 0.05 && b.y + b.height > a.y + 0.05;
            assert!(
                !(x_overlap && y_overlap),
                "{context}: 2D run collision between {:?} [x={:.2}..{:.2}, y={:.2}..{:.2}] and {:?} [x={:.2}..{:.2}, y={:.2}..{:.2}]",
                a.text,
                a.x,
                a.x + a.width,
                a.y,
                a.y + a.height,
                b.text,
                b.x,
                b.x + b.width,
                b.y,
                b.y + b.height,
            );
        }
    }
}

fn assert_monotonic_baselines(layout: &CardLayout, voice: TextFont, context: &str) {
    let mut lines: Vec<(f64, Vec<&LayoutRun>)> = Vec::new();
    for run in &layout.runs {
        if matches!(run.kind, RunKind::Math | RunKind::MathFallback) {
            continue;
        }
        let baseline = run.y + baseline_from_top_for_font(run.kind, voice, run.font_size);
        if let Some((line_base, runs)) = lines.last_mut() {
            assert!(
                baseline + 0.5 >= *line_base,
                "{context}: run {:?} baseline {baseline:.2} jumped backwards from {line_base:.2}",
                run.text
            );
            if (baseline - *line_base).abs() < 0.5 {
                runs.push(run);
                continue;
            }
        }
        lines.push((baseline, vec![run]));
    }

    for pair in lines.windows(2) {
        let Some((upper_base, upper)) = pair.first() else {
            continue;
        };
        let Some((lower_base, lower)) = pair.get(1) else {
            continue;
        };
        let upper_bottom = upper
            .iter()
            .map(|r| r.y + r.height)
            .fold(f64::NEG_INFINITY, f64::max);
        let lower_top = lower.iter().map(|r| r.y).fold(f64::INFINITY, f64::min);
        assert!(
            *lower_base > *upper_base + 1.0 && lower_top >= upper_bottom - 0.01,
            "{context}: vertical line collision: upper bottom={upper_bottom:.2} (base={upper_base:.2}, {:?}) overlaps lower top={lower_top:.2} (base={lower_base:.2}, {:?})",
            upper.iter().map(|r| r.text.as_str()).collect::<Vec<_>>(),
            lower.iter().map(|r| r.text.as_str()).collect::<Vec<_>>(),
        );
    }
}

/// Assert two structural layout invariants across all runs in `layout`:
/// 1. Exhaustive pairwise 2D non-overlap: no two runs ever intersect in `(x, y, w, h)`.
/// 2. Strict monotonic line progression: grouping non-math runs by shared typographic baseline,
///    every consecutive line sits strictly below the previous line (`next_top >= prev_bottom`)
///    and every run stays inside the card's vertical bounds.
fn assert_no_line_or_run_collisions(layout: &CardLayout, voice: TextFont, context: &str) {
    assert!(
        !layout.runs.is_empty(),
        "{context}: expected non-empty runs"
    );
    assert_no_pairwise_2d_overlap(layout, context);
    assert_monotonic_baselines(layout, voice, context);
}

#[test]
fn screenshot_regression_wrapped_list_item_followed_by_indented_sub_bullet_never_collides() {
    let md = concat!(
        "But the most important thing, and I'm avoiding this: Scheduled anything, or queues, or how we handle things that don't work in queues\n\n",
        "This needs some TLC:\n\n",
        "- What happens if I don't do an abstract scheduled thing?\n",
        "- What about things that are conceptually grouped together, like issues? Do we spin up a new queue-as-such for them?\n",
        "- What is a queue? What are its properties and motivations?\n",
        "- How do we think about queue pressure?\n",
        "- What about daily tasks? What about things you don't want to check off daily, thought of as \"done by default\"\n",
        "  - In particular, these thought of as \"signed off on?\""
    );

    let mut loose = CardStyle::loose(TextSizing::AutoHeight);
    loose.font = TextFont::Sans;
    loose.base_font_size = 16.0;

    for width in [240.0, 320.0, 340.0, 360.0, 420.0] {
        let layout = layout_card_styled(md, width, &loose);
        assert_no_line_or_run_collisions(
            &layout,
            loose.font,
            &format!("screenshot loose w={width}"),
        );

        let parent_tail = layout
            .runs
            .iter()
            .find(|r| r.text.contains("default"))
            .expect("parent tail run");
        let child_head = layout
            .runs
            .iter()
            .find(|r| r.text.contains("In particular"))
            .expect("child head run");
        let child_tail = layout
            .runs
            .iter()
            .find(|r| r.text.contains("on?"))
            .expect("child tail run");

        // Child item MUST sit strictly below parent item's final wrapped line, never at the same Y.
        assert!(
            child_head.y >= parent_tail.y + parent_tail.height,
            "w={width}: child y={:.2} collided with parent tail y={:.2}..{:.2}",
            child_head.y,
            parent_tail.y,
            parent_tail.y + parent_tail.height
        );
        // Nested child text MUST be indented further right than parent text.
        assert!(
            child_head.x > parent_tail.x + 10.0,
            "w={width}: child x={:.2} not indented past parent x={:.2}",
            child_head.x,
            parent_tail.x
        );
        assert!(child_tail.y >= child_head.y);
    }

    // Also verify framed card layout and AutoWidth.
    let framed = layout_card_markdown(md, 340.0);
    assert_no_line_or_run_collisions(&framed, TextFont::default(), "screenshot framed");
    let auto = layout_card_styled(md, 340.0, &CardStyle::loose(TextSizing::AutoWidth));
    assert_no_line_or_run_collisions(&auto, TextFont::default(), "screenshot auto-width");
}

#[test]
fn deeply_nested_bulleted_lists_advance_monotonically_and_unwind_indent() {
    let md = concat!(
        "- Level 1 item with enough words to wrap cleanly across multiple lines before nesting\n",
        "  - Level 2 item that also wraps across multiple lines inside the card width\n",
        "    - Level 3 item\n",
        "      - Level 4 item\n",
        "        - Level 5 deepest item\n",
        "    - Level 3 sibling after unwinding\n",
        "  - Level 2 sibling after unwinding\n",
        "- Level 1 final sibling"
    );

    let layout = layout_card_markdown(md, 300.0);
    assert_no_line_or_run_collisions(&layout, TextFont::default(), "deeply nested bullets");

    let bullets: Vec<&LayoutRun> = layout.runs.iter().filter(|r| r.text == "•").collect();
    assert_eq!(bullets.len(), 8);

    // Increasing indent from level 1 -> 5.
    assert!(bullets[0].x < bullets[1].x);
    assert!(bullets[1].x < bullets[2].x);
    assert!(bullets[2].x < bullets[3].x);
    assert!(bullets[3].x < bullets[4].x);
    // Unwinding restores exact parent indent columns.
    assert!((bullets[5].x - bullets[2].x).abs() < 1e-6);
    assert!((bullets[6].x - bullets[1].x).abs() < 1e-6);
    assert!((bullets[7].x - bullets[0].x).abs() < 1e-6);
}

#[test]
fn mixed_ordered_bullet_and_task_lists_render_markers_without_collision() {
    let md = concat!(
        "1. First numbered item that wraps onto a second line nicely\n",
        "   - [ ] Unchecked subtask under item one\n",
        "   - [x] Checked subtask under item one\n\n",
        "     10. Custom-start nested ordered item\n",
        "     11. Next nested ordered item\n",
        "2. Second outer numbered item\n",
        "   - Plain nested bullet"
    );

    let layout = layout_card_markdown(md, 300.0);
    assert_no_line_or_run_collisions(&layout, TextFont::default(), "mixed ordered/bullet/task");

    for expected_marker in ["1.", "[ ]", "[x]", "10.", "11.", "2.", "•"] {
        assert!(
            layout.runs.iter().any(|r| r.text == expected_marker),
            "missing expected list marker {expected_marker:?}"
        );
    }

    // Outer numbering resumes at `2.` right-aligned to the exact same column as `1.`.
    let m1 = layout.runs.iter().find(|r| r.text == "1.").unwrap();
    let m2 = layout.runs.iter().find(|r| r.text == "2.").unwrap();
    assert!(((m1.x + m1.width) - (m2.x + m2.width)).abs() < 0.5);
    assert!(m2.y > m1.y);
}

#[test]
fn multi_paragraph_loose_list_items_keep_marker_on_first_paragraph() {
    let md = concat!(
        "- First paragraph of loose item one.\n\n",
        "  Second paragraph of loose item one.\n\n",
        "  - Nested item inside loose parent.\n\n",
        "  Continuation paragraph after nested list.\n\n",
        "- Second loose item."
    );

    let layout = layout_card_markdown(md, 320.0);
    assert_no_line_or_run_collisions(&layout, TextFont::default(), "multi-paragraph loose list");

    let first_bullet = layout.runs.iter().find(|r| r.text == "•").unwrap();
    let first_para = layout
        .runs
        .iter()
        .find(|r| r.text.contains("First paragraph"))
        .unwrap();
    let second_para = layout
        .runs
        .iter()
        .find(|r| r.text.contains("Second paragraph"))
        .unwrap();
    let continuation = layout
        .runs
        .iter()
        .find(|r| r.text.contains("Continuation"))
        .unwrap();

    // Bullet shares the exact same line as "First paragraph" (never orphaned above it).
    assert!((first_bullet.y - first_para.y).abs() < 0.5);
    // Second paragraph and continuation paragraph sit cleanly below and align to first_para.x.
    assert!(second_para.y >= first_para.y + first_para.height + 6.0);
    assert!((second_para.x - first_para.x).abs() < 1e-6);
    assert!((continuation.x - first_para.x).abs() < 1e-6);
}

#[test]
fn empty_partial_and_rich_block_list_items_never_collide() {
    let cases = [
        ("empty then next", "- \n- Next item"),
        (
            "empty parent with nested child",
            "-\n  - Nested under empty",
        ),
        ("single empty bullet", "-"),
        ("empty task items", "- [ ]\n- [x]\n- [ ] Active"),
        (
            "tight item with blockquote",
            "- Tight parent line\n  > Quoted line inside item",
        ),
        (
            "tight item with fenced code",
            "- Tight parent line\n  ```\n  let a = 1;\n  let b = 2;\n  ```",
        ),
        (
            "item with inline bold code math",
            "- **Bold** `code` $x^2$\n  - Child after rich item",
        ),
        (
            "unbreakable first word does not orphan bullet",
            "- Supercalifragilisticexpialidocious\n  - Child",
        ),
    ];

    for (name, md) in cases {
        let layout = layout_card_markdown(md, 220.0);
        assert_no_line_or_run_collisions(&layout, TextFont::default(), name);
    }

    // Verify unbreakable first word stays on the same line as its bullet.
    let unbreakable = layout_card_markdown("- Supercalifragilisticexpialidocious", 140.0);
    let bullet = unbreakable.runs.iter().find(|r| r.text == "•").unwrap();
    let word = unbreakable
        .runs
        .iter()
        .find(|r| r.text == "Supercalifragilisticexpialidocious")
        .unwrap();
    assert!((bullet.y - word.y).abs() < 0.5);
}

#[test]
fn matrix_all_voices_sizings_chromes_and_widths_have_zero_collisions() {
    let md = concat!(
        "# Agenda\n\n",
        "- Parent item that wraps across lines when narrow\n",
        "  - Child item with **emphasis** and `inline`\n",
        "    - [x] Deep checked task\n",
        "    - [ ] Deep open task\n",
        "  1. Nested numbered one\n",
        "  2. Nested numbered two\n",
        "- Final top-level item"
    );

    let voices = [
        TextFont::Sans,
        TextFont::Serif,
        TextFont::Mono,
        TextFont::Sketch,
        TextFont::Rounded,
    ];
    let sizings = [
        TextSizing::AutoWidth,
        TextSizing::AutoHeight,
        TextSizing::Fixed,
    ];
    let chromes = [CardChrome::Card, CardChrome::Loose];
    let aligns = [TextAlign::Left, TextAlign::Center, TextAlign::Right];

    for voice in voices {
        for sizing in sizings {
            for chrome in chromes {
                for align in aligns {
                    let style = CardStyle {
                        chrome,
                        sizing,
                        align,
                        font: voice,
                        base_font_size: 16.0,
                        ..CardStyle::default()
                    };
                    for width in [120.0, 220.0, 340.0] {
                        let layout = layout_card_styled(md, width, &style);
                        assert_no_line_or_run_collisions(
                            &layout,
                            voice,
                            &format!("{voice:?}/{sizing:?}/{chrome:?}/{align:?}/w={width}"),
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn deterministic_property_fuzz_nested_lists_never_collide() {
    let words = [
        "queue",
        "daily",
        "tasks",
        "signed",
        "default",
        "scheduled",
        "pressure",
        "conceptually",
        "grouped",
        "together",
    ];
    let mut seed: u64 = 0x5EED_8B2A_8912_3456;
    let mut next_u64 = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };

    for case_idx in 0..80 {
        let mut md = String::new();
        let line_count = 3 + (next_u64() % 10) as usize;
        let mut depth = 0_usize;
        for item_idx in 0..line_count {
            let delta = (next_u64() % 3) as usize;
            depth = match delta {
                0 => depth.saturating_sub(1),
                1 => (depth + 1).min(4),
                _ => depth,
            };
            if item_idx == 0 {
                depth = 0;
            }
            for _ in 0..depth {
                md.push_str("   ");
            }
            match next_u64() % 4 {
                0 => md.push_str("- "),
                1 => md.push_str("1. "),
                2 => md.push_str("- [ ] "),
                _ => md.push_str("- [x] "),
            }
            let word_count = usize::try_from(next_u64() % 12).unwrap_or(0);
            for w in 0..word_count {
                if w > 0 {
                    md.push(' ');
                }
                let idx = usize::try_from(next_u64() % (words.len() as u64)).unwrap_or(0);
                md.push_str(words[idx]);
            }
            md.push('\n');
            if next_u64() % 5 == 0 {
                md.push('\n');
            }
        }
        let width_extra = u32::try_from(next_u64() % 240).unwrap_or(0);
        let width = 160.0 + f64::from(width_extra);
        let style = if case_idx % 2 == 0 {
            CardStyle::default()
        } else {
            CardStyle::loose(TextSizing::AutoHeight)
        };
        let layout = layout_card_styled(&md, width, &style);
        assert_no_line_or_run_collisions(
            &layout,
            style.font,
            &format!("fuzz case {case_idx}: {md:?}"),
        );
    }
}
