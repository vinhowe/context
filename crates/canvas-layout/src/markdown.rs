use crate::math::{BuiltInMathLayouter, MathLayouter};
use crate::metrics::{FontSpec, baseline_from_top_for_font, measure_text, measure_text_styled};
use canvas_math::Rect;
use canvas_schema::{CardChrome, CardStyle, TextAlign, TextSizing};
use pulldown_cmark::{Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use serde::{Deserialize, Serialize};

const CARD_PAD_X: f64 = 16.0;
const CARD_PAD_Y: f64 = 14.0;
const LOOSE_PAD_X: f64 = 2.0;
const LOOSE_PAD_Y: f64 = 0.0;
/// CSS `line-height: 1.4` shared across Rust layout, Web `CodeMirror`, and iPad `UITextView`
/// so every voice (including Comic Relief's 1.395em natural line height) gets non-negative
/// half-leading and identical baselines across edit and at-rest states.
const PROSE_LINE_HEIGHT_EM: f64 = 1.4;
const PROSE_HALF_LEAD_EM: f64 = (PROSE_LINE_HEIGHT_EM - 1.0) * 0.5;

/// Exact mapping from UTF-8 byte range in Markdown/LaTeX source to rendered local box.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourceGlyphBox {
    pub byte_start: usize,
    pub byte_end: usize,
    pub rect: Rect,
}

/// Visual kind of a single laid-out text/math run inside a card.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunKind {
    Prose,
    Heading,
    Code,
    Math,
    MathFallback,
}

/// Single positioned text run emitted by Rust layout (zero layout backflow from Web/iPad).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LayoutRun {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub font_size: f64,
    pub bold: bool,
    pub italic: bool,
    pub kind: RunKind,
    pub text: String,
    pub byte_start: usize,
    pub byte_end: usize,
}

/// Positioned vector rule line (fraction bar, radical overbar, horizontal rule).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LayoutRule {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub thickness: f64,
}

/// Background pill box for inline code or malformed LaTeX fallback pills.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LayoutPill {
    pub rect: Rect,
    pub is_error: bool,
}

/// Complete portable laid-out card: positioned runs, bars, pills, source-offset map, and A11y text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CardLayout {
    pub size_width: f64,
    pub size_height: f64,
    pub runs: Vec<LayoutRun>,
    pub rules: Vec<LayoutRule>,
    pub pills: Vec<LayoutPill>,
    pub glyph_boxes: Vec<SourceGlyphBox>,
    pub heading_level: Option<u8>,
    pub spoken_text: String,
    pub math_ml: Option<String>,
}

impl CardLayout {
    /// Map a local card click `(x, y)` to the closest UTF-16 caret offset in `markdown`.
    #[must_use]
    pub fn hit_test_utf16(&self, markdown: &str, local_x: f64, local_y: f64) -> usize {
        let mut best: Option<(f64, &SourceGlyphBox)> = None;
        for box_item in &self.glyph_boxes {
            let cy = box_item.rect.y + box_item.rect.height * 0.5;
            let dy = (local_y - cy).abs();
            let dx = if local_x < box_item.rect.x {
                box_item.rect.x - local_x
            } else if local_x > box_item.rect.x + box_item.rect.width {
                local_x - (box_item.rect.x + box_item.rect.width)
            } else {
                0.0
            };
            let score = dy * 4.0 + dx;
            if best.is_none_or(|(best_score, _)| score < best_score) {
                best = Some((score, box_item));
            }
        }
        let Some((_, hit)) = best else {
            return markdown.encode_utf16().count();
        };
        let frac = if hit.rect.width > 1.0 {
            ((local_x - hit.rect.x) / hit.rect.width).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let start = hit.byte_start.min(markdown.len());
        let end = hit.byte_end.min(markdown.len()).max(start);
        let Some(slice) = markdown.get(start..end) else {
            return byte_to_utf16(markdown, start);
        };
        let char_count = slice.chars().count();
        #[allow(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            clippy::cast_precision_loss
        )]
        let char_idx = ((char_count as f64) * frac).round() as usize;
        let byte_in_slice = slice
            .char_indices()
            .nth(char_idx)
            .map_or(slice.len(), |(idx, _)| idx);
        byte_to_utf16(markdown, start.saturating_add(byte_in_slice))
    }
}

/// Lay out a Markdown + LaTeX card deterministically using `pulldown-cmark` + `BuiltInMathLayouter`.
#[must_use]
pub fn layout_card_markdown(markdown: &str, max_width: f64) -> CardLayout {
    layout_card_styled(markdown, max_width, &CardStyle::default())
}

/// Lay out a Card or Loose Text node honoring its `CardStyle` (chrome padding, auto-width, align, font, size).
#[must_use]
pub fn layout_card_styled(markdown: &str, max_width: f64, style: &CardStyle) -> CardLayout {
    layout_card_styled_with_math(markdown, max_width, style, &BuiltInMathLayouter)
}

/// Lay out a Markdown + LaTeX card with any [`MathLayouter`] implementation.
#[must_use]
pub fn layout_card_with_math(
    markdown: &str,
    max_width: f64,
    math: &dyn MathLayouter,
) -> CardLayout {
    layout_card_styled_with_math(markdown, max_width, &CardStyle::default(), math)
}

const fn min_chrome_width(chrome: CardChrome) -> f64 {
    match chrome {
        CardChrome::Card => 120.0,
        CardChrome::Loose => 16.0,
    }
}

/// Lay out a styled Card or Loose Text node with any [`MathLayouter`] implementation.
#[must_use]
pub fn layout_card_styled_with_math(
    markdown: &str,
    max_width: f64,
    style: &CardStyle,
    math: &dyn MathLayouter,
) -> CardLayout {
    let (pad_x, pad_y) = match style.chrome {
        CardChrome::Card => (CARD_PAD_X, CARD_PAD_Y),
        CardChrome::Loose => (LOOSE_PAD_X, LOOSE_PAD_Y),
    };
    let effective_max_w = max_width.max(min_chrome_width(style.chrome));
    let inner_w = if style.sizing == TextSizing::AutoWidth {
        10_000.0
    } else {
        (effective_max_w - pad_x * 2.0).max(40.0)
    };
    let mut ctx = LayoutBuilder::new(inner_w, pad_x, pad_y, *style, math);
    let parser = Parser::new_ext(
        markdown,
        Options::ENABLE_STRIKETHROUGH | Options::ENABLE_MATH | Options::ENABLE_TASKLISTS,
    );

    for (event, range) in parser.into_offset_iter() {
        ctx.handle_event(&event, range.start, range.end);
    }
    ctx.finish(effective_max_w)
}

#[derive(Clone, Copy)]
enum ListKind {
    Unordered,
    Ordered { next_index: u64 },
}

#[derive(Clone, Copy)]
struct ListLevel {
    kind: ListKind,
    parent_indent: f64,
}

struct PendingItemMarker {
    text: String,
    parent_indent: f64,
    indent: f64,
}

#[derive(Default)]
struct LineState {
    pending_space: bool,
    has_content: bool,
    has_body_content: bool,
    ascent: f64,
    descent: f64,
    start_run: usize,
    start_rule: usize,
    start_pill: usize,
    start_box: usize,
}

struct LayoutBuilder<'a> {
    inner_w: f64,
    pad_x: f64,
    pad_y: f64,
    style: CardStyle,
    math: &'a dyn MathLayouter,
    cursor_x: f64,
    cursor_y: f64,
    max_content_x: f64,
    pending_block_gap: f64,
    has_emitted_content: bool,
    indent: f64,
    list_stack: Vec<ListLevel>,
    pending_item_marker: Option<PendingItemMarker>,
    bold: bool,
    italic: bool,
    heading: Option<u8>,
    first_heading: Option<u8>,
    line: LineState,
    pending_text: Option<(String, usize, usize)>,
    runs: Vec<LayoutRun>,
    rules: Vec<LayoutRule>,
    pills: Vec<LayoutPill>,
    glyph_boxes: Vec<SourceGlyphBox>,
    spoken_parts: Vec<String>,
    math_mls: Vec<String>,
}

impl<'a> LayoutBuilder<'a> {
    fn new(
        inner_w: f64,
        pad_x: f64,
        pad_y: f64,
        style: CardStyle,
        math: &'a dyn MathLayouter,
    ) -> Self {
        Self {
            inner_w,
            pad_x,
            pad_y,
            style,
            math,
            cursor_x: pad_x,
            cursor_y: pad_y,
            max_content_x: pad_x,
            pending_block_gap: 0.0,
            has_emitted_content: false,
            indent: 0.0,
            list_stack: Vec::new(),
            pending_item_marker: None,
            bold: false,
            italic: false,
            heading: None,
            first_heading: None,
            line: LineState::default(),
            pending_text: None,
            runs: Vec::new(),
            rules: Vec::new(),
            pills: Vec::new(),
            glyph_boxes: Vec::new(),
            spoken_parts: Vec::new(),
            math_mls: Vec::new(),
        }
    }

    fn body_size(&self) -> f64 {
        self.style.base_font_size.clamp(10.0, 128.0)
    }

    fn handle_event(&mut self, event: &Event<'_>, byte_start: usize, byte_end: usize) {
        if let Event::Text(text) = event {
            if let Some((buf, _, end)) = &mut self.pending_text {
                buf.push_str(text.as_ref());
                *end = byte_end;
            } else {
                self.pending_text = Some((text.as_ref().to_owned(), byte_start, byte_end));
            }
            return;
        }
        self.flush_pending_text();
        match event {
            Event::Start(tag) => self.on_start(tag),
            Event::End(tag) => self.on_end(*tag),
            Event::InlineMath(latex) => self.emit_math(latex.as_ref(), false, byte_start, byte_end),
            Event::DisplayMath(latex) => self.emit_math(latex.as_ref(), true, byte_start, byte_end),
            Event::Code(code) => self.emit_inline_code(code.as_ref(), byte_start, byte_end),
            Event::SoftBreak => {
                if self.style.sizing == TextSizing::AutoWidth {
                    self.ensure_item_marker_emitted();
                    self.flush_line(0.0);
                } else {
                    self.emit_space();
                }
            }
            Event::HardBreak => {
                self.ensure_item_marker_emitted();
                self.flush_line(0.0);
            }
            Event::TaskListMarker(checked) => {
                let marker = if *checked { "[x]" } else { "[ ]" };
                if let Some(pending) = &mut self.pending_item_marker {
                    marker.clone_into(&mut pending.text);
                } else {
                    self.emit_plain_words(marker, byte_start);
                    self.emit_space();
                }
            }
            Event::Rule => {
                self.ensure_item_marker_emitted();
                self.flush_line(4.0);
                self.apply_pending_block_gap();
                let rule_w = if self.style.sizing == TextSizing::AutoWidth {
                    (self.max_content_x - self.pad_x).max(80.0)
                } else {
                    self.inner_w
                };
                self.rules.push(LayoutRule {
                    x: self.pad_x,
                    y: self.cursor_y + 4.0,
                    width: rule_w,
                    thickness: 1.0,
                });
                self.cursor_y += 12.0;
                self.has_emitted_content = true;
                self.line.start_rule = self.rules.len();
            }
            _ => {}
        }
    }

    fn flush_pending_text(&mut self) {
        if let Some((text, start, end)) = self.pending_text.take() {
            self.emit_text_with_math(&text, start, end);
        }
    }

    fn flush_open_block_line(&mut self, gap: f64) {
        self.ensure_item_marker_emitted();
        if self.line.has_content {
            self.flush_line(gap);
        }
    }

    fn on_start(&mut self, tag: &Tag<'_>) {
        match tag {
            Tag::Paragraph => {
                if self.line.has_content {
                    self.flush_line(8.0);
                }
            }
            Tag::Heading { level, .. } => {
                if self.line.has_content {
                    self.flush_line(8.0);
                }
                let lvl = heading_num(*level);
                self.heading = Some(lvl);
                if self.first_heading.is_none() {
                    self.first_heading = Some(lvl);
                }
                self.bold = true;
            }
            Tag::BlockQuote(_) | Tag::CodeBlock(_) => {
                if self.line.has_content {
                    self.flush_line(6.0);
                }
            }
            Tag::Strong => self.bold = true,
            Tag::Emphasis => self.italic = true,
            Tag::List(start_num) => {
                self.flush_open_block_line(3.0);
                let (kind, step) = match start_num {
                    Some(start) => (ListKind::Ordered { next_index: *start }, 24.0),
                    None => (ListKind::Unordered, 16.0),
                };
                let parent_indent = self.indent;
                self.list_stack.push(ListLevel {
                    kind,
                    parent_indent,
                });
                self.indent += step;
                self.cursor_x = self.pad_x + self.indent;
            }
            Tag::Item => {
                self.flush_open_block_line(3.0);
                let (marker_text, parent_indent) = match self.list_stack.last_mut() {
                    Some(level) => {
                        let text = match &mut level.kind {
                            ListKind::Unordered => "•".to_owned(),
                            ListKind::Ordered { next_index } => {
                                let current = *next_index;
                                *next_index = current.saturating_add(1);
                                format!("{current}.")
                            }
                        };
                        (text, level.parent_indent)
                    }
                    None => ("•".to_owned(), (self.indent - 16.0).max(0.0)),
                };
                self.pending_item_marker = Some(PendingItemMarker {
                    text: marker_text,
                    parent_indent,
                    indent: self.indent,
                });
            }
            _ => {}
        }
    }

    fn ensure_item_marker_emitted(&mut self) {
        if let Some(marker) = self.pending_item_marker.take() {
            self.emit_item_marker(marker);
        }
    }

    fn emit_item_marker(&mut self, marker: PendingItemMarker) {
        if self.line.has_content {
            self.flush_line(3.0);
        }
        let body = self.body_size();
        let base = baseline_from_top_for_font(RunKind::Prose, self.style.font, body);
        let line_ascent = base + body * PROSE_HALF_LEAD_EM;
        let line_descent = body * PROSE_LINE_HEIGHT_EM - line_ascent;
        let marker_w = if marker.text == "•" {
            8.0
        } else {
            measure_text_styled(
                &marker.text,
                FontSpec {
                    kind: RunKind::Prose,
                    font: self.style.font,
                    font_size: body,
                    bold: false,
                    italic: false,
                },
            )
        };
        let gap = 4.0;
        let x = if marker.text == "•" {
            self.pad_x + marker.indent - 12.0
        } else {
            let preferred = self.pad_x + marker.indent - marker_w - gap;
            preferred.max(self.pad_x + marker.parent_indent)
        };
        self.record_line_metrics(line_ascent, line_descent);
        self.runs.push(LayoutRun {
            x,
            y: -base,
            width: marker_w,
            height: body,
            font_size: body,
            bold: false,
            italic: false,
            kind: RunKind::Prose,
            text: marker.text,
            byte_start: 0,
            byte_end: 0,
        });
        self.cursor_x = (x + marker_w + gap).max(self.pad_x + marker.indent);
        self.line.pending_space = false;
    }

    fn on_end(&mut self, tag: TagEnd) {
        match tag {
            TagEnd::Heading(_) => {
                self.flush_line(8.0);
                self.heading = None;
                self.bold = false;
            }
            TagEnd::Paragraph => self.flush_line(8.0),
            TagEnd::BlockQuote(_) | TagEnd::CodeBlock => self.flush_line(6.0),
            TagEnd::Strong => self.bold = false,
            TagEnd::Emphasis => self.italic = false,
            TagEnd::List(_) => {
                self.ensure_item_marker_emitted();
                self.flush_line(4.0);
                if let Some(level) = self.list_stack.pop() {
                    self.indent = level.parent_indent;
                } else {
                    self.indent = (self.indent - 16.0).max(0.0);
                }
                self.cursor_x = self.pad_x + self.indent;
            }
            TagEnd::Item => {
                self.ensure_item_marker_emitted();
                self.flush_line(3.0);
            }
            _ => {}
        }
    }

    fn current_font_size(&self) -> f64 {
        let body = self.body_size();
        match self.heading {
            Some(1) => body * 1.5,
            Some(2) => body * 1.25,
            Some(_) => body * 1.08,
            None => body,
        }
    }

    fn current_run_kind(&self) -> RunKind {
        if self.heading.is_some() {
            RunKind::Heading
        } else {
            RunKind::Prose
        }
    }

    fn current_space_width(&self) -> f64 {
        measure_text_styled(
            " ",
            FontSpec {
                kind: self.current_run_kind(),
                font: self.style.font,
                font_size: self.current_font_size(),
                bold: self.bold,
                italic: self.italic,
            },
        )
    }

    fn apply_pending_block_gap(&mut self) {
        if self.has_emitted_content && self.pending_block_gap > 0.0 {
            self.cursor_y += self.pending_block_gap;
        }
        self.pending_block_gap = 0.0;
    }

    fn record_line_metrics(&mut self, ascent: f64, descent: f64) {
        if !self.line.has_content {
            self.apply_pending_block_gap();
        }
        self.line.ascent = self.line.ascent.max(ascent);
        self.line.descent = self.line.descent.max(descent);
        self.line.has_content = true;
    }

    fn flush_line(&mut self, extra_gap: f64) {
        if self.line.has_content {
            self.max_content_x = self.max_content_x.max(self.cursor_x);
            let baseline_y = self.cursor_y + self.line.ascent;
            let align_dx = self.line_align_dx();
            if let Some(slice) = self.runs.get_mut(self.line.start_run..) {
                for run in slice {
                    run.x += align_dx;
                    run.y += baseline_y;
                }
            }
            if let Some(slice) = self.rules.get_mut(self.line.start_rule..) {
                for rule in slice {
                    rule.x += align_dx;
                    rule.y += baseline_y;
                }
            }
            if let Some(slice) = self.pills.get_mut(self.line.start_pill..) {
                for pill in slice {
                    pill.rect.x += align_dx;
                    pill.rect.y += baseline_y;
                }
            }
            if let Some(slice) = self.glyph_boxes.get_mut(self.line.start_box..) {
                for b in slice {
                    b.rect.x += align_dx;
                    b.rect.y += baseline_y;
                }
            }
            self.cursor_y += self.line.ascent + self.line.descent;
            self.has_emitted_content = true;
            self.pending_block_gap = self.pending_block_gap.max(extra_gap);
        } else if extra_gap > 0.0 && self.has_emitted_content {
            self.pending_block_gap = self.pending_block_gap.max(extra_gap);
        }
        self.cursor_x = self.pad_x + self.indent;
        self.line = LineState {
            pending_space: false,
            has_content: false,
            has_body_content: false,
            ascent: 0.0,
            descent: 0.0,
            start_run: self.runs.len(),
            start_rule: self.rules.len(),
            start_pill: self.pills.len(),
            start_box: self.glyph_boxes.len(),
        };
    }

    fn line_align_dx(&self) -> f64 {
        if self.style.sizing == TextSizing::AutoWidth {
            return 0.0;
        }
        let line_w = (self.cursor_x - (self.pad_x + self.indent)).max(0.0);
        let avail = (self.inner_w - self.indent).max(0.0);
        match self.style.align {
            TextAlign::Left => 0.0,
            TextAlign::Center => ((avail - line_w) * 0.5).max(0.0),
            TextAlign::Right => (avail - line_w).max(0.0),
        }
    }

    fn emit_space(&mut self) {
        if self.line.has_content {
            self.line.pending_space = true;
        }
    }

    fn consume_pending_space(&mut self, extra_pad: f64) {
        if self.line.pending_space {
            self.cursor_x += self.current_space_width() + extra_pad;
            self.line.pending_space = false;
        }
    }

    fn emit_inline_code(&mut self, code: &str, byte_start: usize, byte_end: usize) {
        self.ensure_item_marker_emitted();
        let font_size = (self.current_font_size() * 0.88).max(11.0);
        let text_w = measure_text(code, RunKind::Code, font_size, false, false);
        let width = text_w + 10.0;
        let space_w = if self.line.pending_space {
            self.current_space_width()
        } else {
            0.0
        };
        self.wrap_if_needed(space_w + width);
        self.consume_pending_space(0.0);

        let base = baseline_from_top_for_font(RunKind::Code, self.style.font, font_size);
        let pill_top = -(base + 2.0);
        let pill_h = font_size + 5.0;
        let rect = Rect::new(self.cursor_x, pill_top, width, pill_h);
        self.record_line_metrics(base + 3.0, (pill_h - base).max(font_size * 0.35));
        self.line.has_body_content = true;
        self.pills.push(LayoutPill {
            rect,
            is_error: false,
        });
        self.runs.push(LayoutRun {
            x: self.cursor_x + 5.0,
            y: -base,
            width: text_w,
            height: font_size,
            font_size,
            bold: false,
            italic: false,
            kind: RunKind::Code,
            text: code.to_owned(),
            byte_start,
            byte_end,
        });
        self.glyph_boxes.push(SourceGlyphBox {
            byte_start,
            byte_end,
            rect,
        });
        self.spoken_parts.push(code.to_owned());
        self.cursor_x += width + 1.5;
    }

    fn emit_text_with_math(&mut self, text: &str, base_start: usize, base_end: usize) {
        for seg in split_math_segments(text) {
            let seg_start = base_start.saturating_add(seg.rel_start).min(base_end);
            let seg_end = base_start.saturating_add(seg.rel_end).min(base_end);
            match seg.kind {
                SegmentKind::Text => self.emit_plain_words(seg.content, seg_start),
                SegmentKind::InlineMath => self.emit_math(seg.content, false, seg_start, seg_end),
                SegmentKind::DisplayMath => self.emit_math(seg.content, true, seg_start, seg_end),
            }
        }
    }

    fn emit_plain_words(&mut self, text: &str, base_offset: usize) {
        let font_size = self.current_font_size();
        let kind = self.current_run_kind();
        let base = baseline_from_top_for_font(kind, self.style.font, font_size);
        let line_ascent = base + font_size * PROSE_HALF_LEAD_EM;
        let line_descent = font_size * PROSE_LINE_HEIGHT_EM - line_ascent;
        let mut line_offset = 0_usize;
        let trimmed_trailing_nl = text.strip_suffix('\n').unwrap_or(text);

        for (line_idx, raw_line) in trimmed_trailing_nl.split('\n').enumerate() {
            if line_idx > 0 {
                self.flush_line(0.0);
            }
            let mut cursor = 0_usize;
            for word in raw_line.split_inclusive(' ') {
                let trimmed = word.trim_end_matches(' ');
                let trailing_space = word.len() > trimmed.len();
                if !trimmed.is_empty() {
                    self.ensure_item_marker_emitted();
                    let width = measure_text_styled(
                        trimmed,
                        FontSpec {
                            kind,
                            font: self.style.font,
                            font_size,
                            bold: self.bold,
                            italic: self.italic,
                        },
                    );
                    let space_w = if self.line.pending_space {
                        self.current_space_width()
                    } else {
                        0.0
                    };
                    self.wrap_if_needed(space_w + width);
                    let had_space = self.line.pending_space;
                    let word_x = if had_space {
                        self.cursor_x + self.current_space_width()
                    } else {
                        self.cursor_x
                    };
                    let b_start = base_offset
                        .saturating_add(line_offset)
                        .saturating_add(cursor);
                    let b_end = b_start.saturating_add(trimmed.len());
                    self.push_or_coalesce_word(
                        trimmed,
                        (word_x, width, font_size),
                        (b_start, b_end),
                        (kind, base, had_space),
                    );
                    self.record_line_metrics(line_ascent, line_descent);
                    self.line.has_body_content = true;
                    self.glyph_boxes.push(SourceGlyphBox {
                        byte_start: b_start,
                        byte_end: b_end,
                        rect: Rect::new(word_x, -base, width, font_size * 1.25),
                    });
                    self.spoken_parts.push(trimmed.to_owned());
                    self.cursor_x = word_x + width;
                    self.line.pending_space = false;
                }
                if trailing_space {
                    self.emit_space();
                }
                cursor = cursor.saturating_add(word.len());
            }
            line_offset = line_offset.saturating_add(raw_line.len()).saturating_add(1);
        }
    }

    fn push_or_coalesce_word(
        &mut self,
        trimmed: &str,
        geom: (f64, f64, f64),
        bytes: (usize, usize),
        style: (RunKind, f64, bool),
    ) {
        let (word_x, width, font_size) = geom;
        let (byte_start, byte_end) = bytes;
        let (kind, base, had_space) = style;

        if self.runs.len() > self.line.start_run
            && let Some(last) = self.runs.last_mut()
            && last.kind == kind
            && last.bold == self.bold
            && last.italic == self.italic
            && (last.font_size - font_size).abs() < 0.01
            && (self.cursor_x - (last.x + last.width)).abs() < 0.5
        {
            if had_space {
                last.text.push(' ');
            }
            last.text.push_str(trimmed);
            last.width = (word_x + width) - last.x;
            last.byte_end = byte_end;
            return;
        }

        self.runs.push(LayoutRun {
            x: word_x,
            y: -base,
            width,
            height: font_size,
            font_size,
            bold: self.bold,
            italic: self.italic,
            kind,
            text: trimmed.to_owned(),
            byte_start,
            byte_end,
        });
    }

    fn emit_math(&mut self, latex: &str, display: bool, byte_start: usize, byte_end: usize) {
        let laid = self.math.layout_math(latex, display);
        self.ensure_item_marker_emitted();
        if display {
            self.flush_line(6.0);
        } else {
            let space_w = if self.line.pending_space {
                self.current_space_width() + 1.5
            } else {
                0.0
            };
            self.wrap_if_needed(space_w + laid.width);
            self.consume_pending_space(1.5);
        }

        let origin_x = if display {
            if self.style.sizing == TextSizing::AutoWidth {
                self.pad_x
            } else {
                self.pad_x + ((self.inner_w - laid.width) * 0.5).max(0.0)
            }
        } else {
            self.cursor_x
        };
        let rel_top = -laid.baseline;
        let rect = Rect::new(origin_x, rel_top, laid.width, laid.height);
        if laid.is_fallback {
            self.pills.push(LayoutPill {
                rect,
                is_error: true,
            });
        }
        let run_kind = if laid.is_fallback {
            RunKind::MathFallback
        } else {
            RunKind::Math
        };
        for run in laid.runs {
            self.runs.push(LayoutRun {
                x: origin_x + run.x,
                y: rel_top + run.y,
                width: run.width,
                height: run.height,
                font_size: run.font_size,
                bold: false,
                italic: run.italic,
                kind: run_kind,
                text: run.text,
                byte_start,
                byte_end,
            });
        }
        for rule in laid.rules {
            self.rules.push(LayoutRule {
                x: origin_x + rule.x,
                y: rel_top + rule.y,
                width: rule.width,
                thickness: rule.thickness,
            });
        }
        self.glyph_boxes.push(SourceGlyphBox {
            byte_start,
            byte_end,
            rect,
        });
        self.spoken_parts.push(laid.spoken_label);
        self.math_mls.push(laid.math_ml);
        let descent = (laid.height - laid.baseline).max(self.body_size() * 0.35);
        self.record_line_metrics(laid.baseline + 2.0, descent);
        self.line.has_body_content = true;
        if display {
            self.max_content_x = self.max_content_x.max(origin_x + laid.width);
            self.flush_line(8.0);
        } else {
            self.cursor_x = origin_x + laid.width + 1.5;
        }
    }

    fn wrap_if_needed(&mut self, next_w: f64) {
        if self.style.sizing == TextSizing::AutoWidth {
            return;
        }
        let right_edge = self.pad_x + self.inner_w;
        if self.line.has_body_content && self.cursor_x + next_w > right_edge {
            self.flush_line(0.0);
        }
    }

    fn finish(mut self, max_width: f64) -> CardLayout {
        self.flush_pending_text();
        self.ensure_item_marker_emitted();
        self.flush_line(0.0);
        let max_y = self
            .runs
            .iter()
            .map(|r| r.y + r.height)
            .chain(self.pills.iter().map(|p| p.rect.y + p.rect.height))
            .fold(self.cursor_y, f64::max);
        let max_x = self
            .runs
            .iter()
            .map(|r| r.x + r.width)
            .chain(self.pills.iter().map(|p| p.rect.x + p.rect.width))
            .chain(self.rules.iter().map(|r| r.x + r.width))
            .fold(self.pad_x, f64::max);
        let math_ml = if self.math_mls.is_empty() {
            None
        } else {
            Some(self.math_mls.join(" "))
        };
        let min_w = if self.style.chrome == CardChrome::Loose
            && self.style.sizing == TextSizing::AutoWidth
            && self.has_emitted_content
        {
            self.pad_x * 2.0 + 4.0
        } else {
            min_chrome_width(self.style.chrome)
        };
        let body = self.body_size();
        let single_line_h = body * PROSE_LINE_HEIGHT_EM;
        let min_h = match self.style.chrome {
            CardChrome::Card => 52.0,
            CardChrome::Loose => single_line_h + self.pad_y * 2.0,
        };
        let content_width = (max_x + self.pad_x).max(min_w);
        let size_width = match self.style.sizing {
            TextSizing::AutoWidth => content_width,
            TextSizing::AutoHeight => max_width.max(content_width),
            TextSizing::Fixed => max_width.max(min_w),
        };
        CardLayout {
            size_width,
            size_height: (max_y + self.pad_y).max(min_h),
            runs: self.runs,
            rules: self.rules,
            pills: self.pills,
            glyph_boxes: self.glyph_boxes,
            heading_level: self.first_heading,
            spoken_text: self.spoken_parts.join(" "),
            math_ml,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SegmentKind {
    Text,
    InlineMath,
    DisplayMath,
}

struct TextSegment<'a> {
    kind: SegmentKind,
    content: &'a str,
    rel_start: usize,
    rel_end: usize,
}

fn split_math_segments(input: &str) -> Vec<TextSegment<'_>> {
    let mut out = Vec::new();
    let bytes = input.as_bytes();
    let mut i = 0_usize;
    let mut text_start = 0_usize;

    while let Some(&b) = bytes.get(i) {
        if b == b'\\' && bytes.get(i + 1) == Some(&b'$') {
            i += 2;
            continue;
        }
        if b == b'$' {
            let is_display = bytes.get(i + 1) == Some(&b'$');
            let delim_len = if is_display { 2 } else { 1 };
            if let Some(close_rel) = find_closing_dollar(bytes, i + delim_len, is_display) {
                if i > text_start
                    && let Some(slice) = input.get(text_start..i)
                {
                    out.push(TextSegment {
                        kind: SegmentKind::Text,
                        content: slice,
                        rel_start: text_start,
                        rel_end: i,
                    });
                }
                let content_start = i + delim_len;
                let content_end = content_start + close_rel;
                if let Some(math_slice) = input.get(content_start..content_end) {
                    out.push(TextSegment {
                        kind: if is_display {
                            SegmentKind::DisplayMath
                        } else {
                            SegmentKind::InlineMath
                        },
                        content: math_slice,
                        rel_start: i,
                        rel_end: content_end + delim_len,
                    });
                }
                i = content_end + delim_len;
                text_start = i;
                continue;
            }
            // Unclosed `$`: render half-typed LaTeX fragments as a fallback pill, while keeping
            // plain currency like `$5` as ordinary prose.
            if let Some(rest) = input.get(i..)
                && (rest.starts_with("$$") || rest.contains('\\') || rest.contains('{'))
            {
                if i > text_start
                    && let Some(slice) = input.get(text_start..i)
                {
                    out.push(TextSegment {
                        kind: SegmentKind::Text,
                        content: slice,
                        rel_start: text_start,
                        rel_end: i,
                    });
                }
                out.push(TextSegment {
                    kind: SegmentKind::InlineMath,
                    content: rest,
                    rel_start: i,
                    rel_end: input.len(),
                });
                return out;
            }
        }
        i += 1;
    }

    if text_start < input.len()
        && let Some(tail) = input.get(text_start..)
    {
        out.push(TextSegment {
            kind: SegmentKind::Text,
            content: tail,
            rel_start: text_start,
            rel_end: input.len(),
        });
    }
    out
}

fn find_closing_dollar(bytes: &[u8], start: usize, display: bool) -> Option<usize> {
    let mut idx = start;
    while let Some(&b) = bytes.get(idx) {
        if b == b'\\' {
            idx = idx.saturating_add(2);
            continue;
        }
        if b == b'$' {
            if display {
                if bytes.get(idx + 1) == Some(&b'$') {
                    return Some(idx - start);
                }
            } else {
                return Some(idx - start);
            }
        }
        idx += 1;
    }
    None
}

fn heading_num(level: HeadingLevel) -> u8 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn byte_to_utf16(text: &str, byte_idx: usize) -> usize {
    let clamped = byte_idx.min(text.len());
    let mut safe = clamped;
    while safe > 0 && !text.is_char_boundary(safe) {
        safe -= 1;
    }
    text.get(..safe)
        .map_or(0, |prefix| prefix.encode_utf16().count())
}
