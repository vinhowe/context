use crate::math::{MathGlyphItem, MathLayouter, MathPathItem, MathRectItem, MathStrokeSegment};
use crate::metrics::{FontSpec, PROSE_LINE_HEIGHT_EM, baseline_from_top_for_font, heading_scale};
use crate::parley_shaper::{
    BlockShapeParams, FontBlobMap, InlinePiece, ParleyShaper, ShapedGlyph, ShapedOutput,
};
use crate::source_lines::{
    TextFrag, byte_to_utf16, count_intervening_blank_lines, count_trailing_blank_lines,
    map_frag_subrange, map_frags_range, skip_leading_whitespace, trim_trailing_line_breaks,
};
pub(crate) use crate::source_lines::{ceil_char_boundary, floor_char_boundary};
use canvas_math::Rect;
use canvas_schema::{CardChrome, CardStyle, TextFont, TextSizing};
use pulldown_cmark::{Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;

const CARD_PAD_X: f64 = 16.0;
const CARD_PAD_Y: f64 = 14.0;
const LOOSE_PAD_X: f64 = 2.0;
const LOOSE_PAD_Y: f64 = 0.0;

thread_local! {
    static DEFAULT_SHAPER: RefCell<ParleyShaper> = RefCell::new(ParleyShaper::new());
}

/// Exact mapping from UTF-8 byte range in Markdown/LaTeX source to rendered local box.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourceGlyphBox {
    pub byte_start: usize,
    pub byte_end: usize,
    pub rect: Rect,
    #[serde(default)]
    pub is_rtl: bool,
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
    #[serde(skip, default)]
    pub shaped_glyphs: Vec<ShapedGlyph>,
    #[serde(skip, default)]
    pub glyph_blobs: FontBlobMap,
    #[serde(skip, default)]
    pub math_glyphs: Vec<MathGlyphItem>,
    #[serde(skip, default)]
    pub math_paths: Vec<MathPathItem>,
    #[serde(skip, default)]
    pub math_rects: Vec<MathRectItem>,
    #[serde(skip, default)]
    pub math_strokes: Vec<MathStrokeSegment>,
    #[serde(skip, default)]
    pub needed_fallback_scripts: u32,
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
        let raw_frac = if hit.rect.width > 1.0 && local_x.is_finite() && hit.rect.x.is_finite() {
            ((local_x - hit.rect.x) / hit.rect.width).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let frac = if hit.is_rtl { 1.0 - raw_frac } else { raw_frac };
        let start = hit.byte_start.min(markdown.len());
        let end = hit.byte_end.min(markdown.len()).max(start);
        let Some(slice) = markdown.get(start..end) else {
            return byte_to_utf16(markdown, start);
        };
        let char_count = f64::from(u32::try_from(slice.chars().count()).unwrap_or(u32::MAX));
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "frac in 0..=1 gives non-negative char index"
        )]
        let char_idx = (char_count * frac).round() as usize;
        let byte_in_slice = slice
            .char_indices()
            .nth(char_idx)
            .map_or(slice.len(), |(idx, _)| idx);
        byte_to_utf16(markdown, start.saturating_add(byte_in_slice))
    }
}

/// Lay out a Markdown + LaTeX card deterministically using `pulldown-cmark` + `parley` + `RaTeX`.
#[must_use]
pub fn layout_card_markdown(markdown: &str, max_width: f64) -> CardLayout {
    layout_card_styled(markdown, max_width, &CardStyle::default())
}

/// Lay out a Card or Loose Text node honoring its `CardStyle` (chrome padding, auto-width, align, font, size).
#[must_use]
pub fn layout_card_styled(markdown: &str, max_width: f64, style: &CardStyle) -> CardLayout {
    layout_card_styled_with_math(
        markdown,
        max_width,
        style,
        &crate::ratex_adapter::RatexMathLayouter,
    )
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
    layout_card_styled_with_context(markdown, max_width, style, None, math)
}

/// Lay out a styled Card or Loose Text node using an optional [`ParleyShaper`] and [`MathLayouter`].
///
/// Prose, headings, lists, and inline code are always shaped with `parley 0.13.0` (`harfrust` +
/// `skrifa`), emitting GPU-ready [`ShapedGlyph`] runs alongside exact `SourceGlyphBox` caret
/// mappings and Focus-Swap bounds. When `shaper` is `None`, a thread-local default shaper backed
/// by the embedded fallback font is used.
#[must_use]
pub fn layout_card_styled_with_context(
    markdown: &str,
    max_width: f64,
    style: &CardStyle,
    shaper: Option<&mut ParleyShaper>,
    math: &dyn MathLayouter,
) -> CardLayout {
    if let Some(s) = shaper {
        return layout_card_with_shaper(markdown, max_width, style, s, math);
    }
    DEFAULT_SHAPER.with(|cell| {
        if let Ok(mut guard) = cell.try_borrow_mut() {
            layout_card_with_shaper(markdown, max_width, style, &mut guard, math)
        } else {
            let mut local = ParleyShaper::new();
            layout_card_with_shaper(markdown, max_width, style, &mut local, math)
        }
    })
}

fn layout_card_with_shaper(
    markdown: &str,
    max_width: f64,
    style: &CardStyle,
    shaper: &mut ParleyShaper,
    math: &dyn MathLayouter,
) -> CardLayout {
    let (pad_x, pad_y) = match style.chrome {
        CardChrome::Card => (CARD_PAD_X, CARD_PAD_Y),
        CardChrome::Loose => (LOOSE_PAD_X, LOOSE_PAD_Y),
    };
    let safe_max_w = if max_width.is_finite() {
        max_width
    } else {
        min_chrome_width(style.chrome)
    };
    let effective_max_w = safe_max_w.max(min_chrome_width(style.chrome));
    let inner_w = if style.sizing == TextSizing::AutoWidth {
        10_000.0
    } else {
        (effective_max_w - pad_x * 2.0).max(40.0)
    };
    let mut ctx = LayoutBuilder::new(markdown, (inner_w, pad_x, pad_y), *style, shaper, math);
    let parser = Parser::new_ext(
        markdown,
        Options::ENABLE_STRIKETHROUGH | Options::ENABLE_MATH | Options::ENABLE_TASKLISTS,
    );

    for (event, range) in parser.into_offset_iter() {
        ctx.handle_event(&event, range.start, range.end);
    }
    ctx.finish(effective_max_w)
}

#[derive(Default, Clone, Copy)]
struct InlineStyleFlags {
    bold: bool,
    italic: bool,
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
    marker_byte: usize,
}

struct LayoutBuilder<'a> {
    source: &'a str,
    inner_w: f64,
    pad_x: f64,
    pad_y: f64,
    style: CardStyle,
    shaper: &'a mut ParleyShaper,
    math: &'a dyn MathLayouter,
    cursor_y: f64,
    max_content_x: f64,
    last_content_end: Option<usize>,
    has_emitted_content: bool,
    indent: f64,
    list_stack: Vec<ListLevel>,
    pending_item_marker: Option<PendingItemMarker>,
    inline_flags: InlineStyleFlags,
    heading: Option<u8>,
    first_heading: Option<u8>,
    pending_text: String,
    pending_frags: Vec<TextFrag>,
    pending_pieces: Vec<InlinePiece>,
    runs: Vec<LayoutRun>,
    rules: Vec<LayoutRule>,
    pills: Vec<LayoutPill>,
    glyph_boxes: Vec<SourceGlyphBox>,
    shaped_glyphs: Vec<ShapedGlyph>,
    glyph_blobs: FontBlobMap,
    math_glyphs: Vec<MathGlyphItem>,
    math_paths: Vec<MathPathItem>,
    math_rects: Vec<MathRectItem>,
    math_strokes: Vec<MathStrokeSegment>,
    spoken_parts: Vec<String>,
    math_mls: Vec<String>,
    needed_fallback_scripts: u32,
}

impl<'a> LayoutBuilder<'a> {
    fn new(
        source: &'a str,
        dims: (f64, f64, f64),
        style: CardStyle,
        shaper: &'a mut ParleyShaper,
        math: &'a dyn MathLayouter,
    ) -> Self {
        let (inner_w, pad_x, pad_y) = dims;
        let mut shaped_glyphs = Vec::new();
        let mut glyph_boxes = Vec::new();
        if !source.is_empty() {
            shaped_glyphs.reserve(source.len().min(4096));
            glyph_boxes.reserve((source.len() / 8).clamp(4, 1024));
        }
        Self {
            source,
            inner_w,
            pad_x,
            pad_y,
            style,
            shaper,
            math,
            cursor_y: pad_y,
            max_content_x: pad_x,
            last_content_end: None,
            has_emitted_content: false,
            indent: 0.0,
            list_stack: Vec::new(),
            pending_item_marker: None,
            inline_flags: InlineStyleFlags::default(),
            heading: None,
            first_heading: None,
            pending_text: String::new(),
            pending_frags: Vec::new(),
            pending_pieces: Vec::new(),
            runs: Vec::new(),
            rules: Vec::new(),
            pills: Vec::new(),
            glyph_boxes,
            shaped_glyphs,
            glyph_blobs: FontBlobMap::default(),
            math_glyphs: Vec::new(),
            math_paths: Vec::new(),
            math_rects: Vec::new(),
            math_strokes: Vec::new(),
            spoken_parts: Vec::new(),
            math_mls: Vec::new(),
            needed_fallback_scripts: 0,
        }
    }

    fn body_size(&self) -> f64 {
        if self.style.base_font_size.is_finite() {
            self.style.base_font_size.clamp(10.0, 128.0)
        } else {
            16.0
        }
    }

    fn handle_event(&mut self, event: &Event<'_>, byte_start: usize, byte_end: usize) {
        if let Event::Text(text) = event {
            let safe_start = byte_start.min(self.source.len());
            let safe_end = byte_end.min(self.source.len()).max(safe_start);
            let buf_start = self.pending_text.len();
            self.pending_text.push_str(text.as_ref());
            let buf_end = self.pending_text.len();
            let is_one_to_one = text.len() == safe_end.saturating_sub(safe_start);
            if is_one_to_one
                && let Some(last) = self.pending_frags.last_mut()
                && last.is_one_to_one()
                && last.orig_end == safe_start
            {
                last.buf_end = buf_end;
                last.orig_end = safe_end;
            } else {
                self.pending_frags.push(TextFrag {
                    buf_start,
                    buf_end,
                    orig_start: safe_start,
                    orig_end: safe_end,
                });
            }
            return;
        }
        self.flush_pending_text();
        match event {
            Event::Start(tag) => self.on_start(tag, byte_start),
            Event::End(tag) => self.on_end(*tag),
            Event::InlineMath(latex) => self.emit_math(latex.as_ref(), false, byte_start, byte_end),
            Event::DisplayMath(latex) => self.emit_math(latex.as_ref(), true, byte_start, byte_end),
            Event::Code(code) => self.emit_inline_code(code.as_ref(), byte_start, byte_end),
            Event::SoftBreak | Event::HardBreak => self.flush_parley_block(),
            Event::TaskListMarker(checked) => {
                let marker = if *checked { "[x]" } else { "[ ]" };
                if let Some(pending) = &mut self.pending_item_marker {
                    marker.clone_into(&mut pending.text);
                } else {
                    self.emit_plain_words(marker, byte_start, byte_end);
                    self.push_parley_space(byte_end, byte_end);
                }
            }
            Event::Rule => {
                self.flush_parley_block();
                self.advance_for_source_position(byte_start);
                let line_h = self.body_size() * PROSE_LINE_HEIGHT_EM;
                let rule_w = if self.style.sizing == TextSizing::AutoWidth {
                    (self.max_content_x - self.pad_x).max(80.0)
                } else {
                    self.inner_w
                };
                self.rules.push(LayoutRule {
                    x: self.pad_x,
                    y: self.cursor_y + line_h * 0.5,
                    width: rule_w,
                    thickness: 1.0,
                });
                self.cursor_y += line_h;
                self.has_emitted_content = true;
                self.note_content_end(byte_end);
            }
            _ => {}
        }
    }

    fn flush_pending_text(&mut self) {
        if self.pending_text.is_empty() {
            self.pending_frags.clear();
            return;
        }
        let mut text = core::mem::take(&mut self.pending_text);
        let mut frags = core::mem::take(&mut self.pending_frags);
        self.emit_text_with_math(&text, &frags);
        text.clear();
        frags.clear();
        self.pending_text = text;
        self.pending_frags = frags;
    }

    fn flush_open_block_line(&mut self) {
        if !self.pending_pieces.is_empty() || self.pending_item_marker.is_some() {
            self.flush_parley_block();
        }
    }

    fn flush_block_if_open(&mut self) {
        if !self.pending_pieces.is_empty() {
            self.flush_parley_block();
        }
    }

    fn start_list_item(&mut self, byte_start: usize) {
        self.flush_open_block_line();
        let marker_byte = skip_leading_whitespace(self.source, byte_start);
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
            marker_byte,
        });
    }

    fn on_start(&mut self, tag: &Tag<'_>, byte_start: usize) {
        match tag {
            Tag::Paragraph | Tag::BlockQuote(_) | Tag::CodeBlock(_) => self.flush_block_if_open(),
            Tag::Heading { level, .. } => {
                self.flush_block_if_open();
                let lvl = heading_num(*level);
                self.heading = Some(lvl);
                if self.first_heading.is_none() {
                    self.first_heading = Some(lvl);
                }
                self.inline_flags.bold = true;
            }
            Tag::Strong => self.inline_flags.bold = true,
            Tag::Emphasis => self.inline_flags.italic = true,
            Tag::List(start_num) => {
                self.flush_open_block_line();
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
            }
            Tag::Item => self.start_list_item(byte_start),
            _ => {}
        }
    }

    fn on_end(&mut self, tag: TagEnd) {
        match tag {
            TagEnd::Heading(_) => {
                self.flush_parley_block();
                self.heading = None;
                self.inline_flags.bold = false;
            }
            TagEnd::Paragraph | TagEnd::BlockQuote(_) | TagEnd::CodeBlock | TagEnd::Item => {
                self.flush_parley_block();
            }
            TagEnd::Strong => self.inline_flags.bold = false,
            TagEnd::Emphasis => self.inline_flags.italic = false,
            TagEnd::List(_) => {
                self.flush_parley_block();
                if let Some(level) = self.list_stack.pop() {
                    self.indent = level.parent_indent;
                } else {
                    self.indent = (self.indent - 16.0).max(0.0);
                }
            }
            _ => {}
        }
    }

    fn current_font_size(&self) -> f64 {
        let body = self.body_size();
        self.heading.map_or(body, |lvl| body * heading_scale(lvl))
    }

    fn current_run_kind(&self) -> RunKind {
        if self.heading.is_some() {
            RunKind::Heading
        } else {
            RunKind::Prose
        }
    }

    #[expect(clippy::cast_precision_loss, reason = "blank line count in card")]
    fn advance_for_source_position(&mut self, byte_start: usize) {
        if !self.pending_pieces.is_empty() {
            return;
        }
        let blanks = count_intervening_blank_lines(self.source, self.last_content_end, byte_start);
        if blanks > 0 {
            self.cursor_y += self.body_size() * PROSE_LINE_HEIGHT_EM * blanks as f64;
        }
    }

    fn note_content_end(&mut self, byte_end: usize) {
        let trimmed = trim_trailing_line_breaks(self.source, byte_end);
        self.last_content_end = Some(
            self.last_content_end
                .map_or(trimmed, |prev| prev.max(trimmed)),
        );
    }

    fn push_parley_space(&mut self, byte_start: usize, byte_end: usize) {
        if !self.pending_pieces.is_empty() {
            self.pending_pieces.push(InlinePiece::Text {
                text: " ".to_owned(),
                byte_start,
                byte_end,
                font_size: self.current_font_size(),
                kind: self.current_run_kind(),
                bold: self.inline_flags.bold,
                italic: self.inline_flags.italic,
            });
        }
    }

    fn flush_parley_block(&mut self) {
        let mut pieces = core::mem::take(&mut self.pending_pieces);
        let marker = self.pending_item_marker.take();
        if pieces.is_empty() && marker.is_none() {
            self.pending_pieces = pieces;
            return;
        }
        if pieces.is_empty()
            && let Some(ref m) = marker
        {
            self.advance_for_source_position(m.marker_byte);
            self.note_content_end(m.marker_byte);
        }
        let params = BlockShapeParams {
            style: self.style,
            base_font_size: self.body_size(),
            pad_x: self.pad_x,
            indent: marker.as_ref().map_or(self.indent, |m| m.indent),
            inner_w: self.inner_w,
            cursor_y: self.cursor_y,
            marker: marker.as_ref().map(|m| (m.text.as_str(), m.parent_indent)),
        };
        let pill_start_idx = self.pills.len();
        let mut out = ShapedOutput {
            runs: &mut self.runs,
            rules: &mut self.rules,
            pills: &mut self.pills,
            glyph_boxes: &mut self.glyph_boxes,
            shaped_glyphs: &mut self.shaped_glyphs,
            glyph_blobs: &mut self.glyph_blobs,
            math_glyphs: &mut self.math_glyphs,
            math_paths: &mut self.math_paths,
            math_rects: &mut self.math_rects,
            math_strokes: &mut self.math_strokes,
            spoken_parts: &mut self.spoken_parts,
            math_mls: &mut self.math_mls,
        };
        let res = self
            .shaper
            .shape_paragraph(self.source, &pieces, params, &mut out);
        pieces.clear();
        self.pending_pieces = pieces;
        self.shape_fallback_pill_glyphs(pill_start_idx);
        self.needed_fallback_scripts |= res.needed_fallback_scripts;
        if res.emitted_content {
            self.cursor_y = res.next_y;
            self.max_content_x = self.max_content_x.max(res.max_right_x);
            self.has_emitted_content = true;
        }
    }

    fn shape_fallback_pill_glyphs(&mut self, pill_start_idx: usize) {
        for pill in self.pills.get(pill_start_idx..).unwrap_or(&[]) {
            if pill.is_error
                && let Some(run) = self.runs.iter().find(|r| {
                    r.kind == RunKind::MathFallback
                        && (r.x - (pill.rect.x + 6.0)).abs() < 0.5
                        && (r.y - (pill.rect.y + 2.0)).abs() < 0.5
                })
            {
                let base = baseline_from_top_for_font(
                    RunKind::MathFallback,
                    self.style.font,
                    run.font_size,
                );
                if let Some((_, glyphs)) = self.shaper.shape_inline_fragment_with_blobs(
                    &run.text,
                    FontSpec {
                        kind: RunKind::MathFallback,
                        font: TextFont::Mono,
                        font_size: run.font_size,
                        bold: false,
                        italic: false,
                    },
                    (run.x, run.y + base),
                    &mut self.glyph_blobs,
                ) {
                    self.shaped_glyphs.extend(glyphs);
                }
            }
        }
    }

    fn emit_inline_code(&mut self, code: &str, byte_start: usize, byte_end: usize) {
        self.advance_for_source_position(byte_start);
        self.note_content_end(byte_end);
        let font_size = (self.current_font_size() * 0.88).max(11.0);
        self.pending_pieces.push(InlinePiece::InlineCode {
            code: code.to_owned(),
            byte_start,
            byte_end,
            font_size,
        });
    }

    fn emit_text_with_math(&mut self, text: &str, frags: &[TextFrag]) {
        if !text.as_bytes().contains(&b'$') {
            self.emit_text_frags_range(text, frags, 0, text.len());
            return;
        }
        for seg in split_math_segments(text, frags, self.source) {
            match seg.kind {
                SegmentKind::Text => {
                    self.emit_text_frags_range(text, frags, seg.rel_start, seg.rel_end);
                }
                SegmentKind::InlineMath | SegmentKind::DisplayMath => {
                    let (seg_start, seg_end) =
                        map_frags_range(self.source, frags, seg.rel_start, seg.rel_end);
                    self.emit_math(
                        seg.content,
                        seg.kind == SegmentKind::DisplayMath,
                        seg_start,
                        seg_end,
                    );
                }
            }
        }
    }

    fn emit_text_frags_range(
        &mut self,
        text: &str,
        frags: &[TextFrag],
        rel_start: usize,
        rel_end: usize,
    ) {
        for frag in frags {
            if frag.buf_end <= rel_start || frag.buf_start >= rel_end {
                continue;
            }
            let sub_buf_start = frag.buf_start.max(rel_start);
            let sub_buf_end = frag.buf_end.min(rel_end);
            let Some(sub_text) = text.get(sub_buf_start..sub_buf_end) else {
                continue;
            };
            let (orig_start, orig_end) =
                map_frag_subrange(self.source, *frag, sub_buf_start, sub_buf_end);
            self.emit_plain_words(sub_text, orig_start, orig_end);
        }
    }

    fn emit_plain_words(&mut self, text: &str, base_offset: usize, end_offset: usize) {
        self.advance_for_source_position(base_offset);
        self.note_content_end(end_offset);
        let font_size = self.current_font_size();
        let kind = self.current_run_kind();
        let trimmed_trailing_nl = text.strip_suffix('\n').unwrap_or(text);
        if !trimmed_trailing_nl.is_empty() {
            self.pending_pieces.push(InlinePiece::Text {
                text: trimmed_trailing_nl.to_owned(),
                byte_start: base_offset,
                byte_end: trim_trailing_line_breaks(self.source, end_offset),
                font_size,
                kind,
                bold: self.inline_flags.bold,
                italic: self.inline_flags.italic,
            });
        }
    }

    fn emit_math(&mut self, latex: &str, display: bool, byte_start: usize, byte_end: usize) {
        let laid = self
            .math
            .layout_math_sized(latex, display, self.current_font_size());
        if !display {
            self.advance_for_source_position(byte_start);
            self.note_content_end(byte_end);
            self.pending_pieces.push(InlinePiece::InlineMath {
                laid,
                byte_start,
                byte_end,
            });
            return;
        }
        self.flush_parley_block();
        self.advance_for_source_position(byte_start);
        self.note_content_end(byte_end);

        let origin_x = if self.style.sizing == TextSizing::AutoWidth {
            self.pad_x
        } else {
            self.pad_x + ((self.inner_w - laid.width) * 0.5).max(0.0)
        };
        let laid_width = laid.width;
        let laid_height = laid.height;
        let laid_baseline = laid.baseline;
        let top_y = self.cursor_y + 2.0;
        self.push_display_math(laid, (origin_x, top_y), (byte_start, byte_end));
        let descent = (laid_height - laid_baseline).max(self.body_size() * 0.35);
        self.cursor_y += laid_baseline + 2.0 + descent;
        self.max_content_x = self.max_content_x.max(origin_x + laid_width);
        self.has_emitted_content = true;
    }

    fn push_display_math(
        &mut self,
        laid: crate::math::MathLayout,
        origin: (f64, f64),
        byte_range: (usize, usize),
    ) {
        let (origin_x, top_y) = origin;
        let (byte_start, byte_end) = byte_range;
        let rect = Rect::new(origin_x, top_y, laid.width, laid.height);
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
        if laid.is_fallback
            && let Some(first_run) = laid.runs.first()
        {
            let base = baseline_from_top_for_font(
                RunKind::MathFallback,
                self.style.font,
                first_run.font_size,
            );
            if let Some((_, glyphs)) = self.shaper.shape_inline_fragment_with_blobs(
                &first_run.text,
                FontSpec {
                    kind: RunKind::MathFallback,
                    font: TextFont::Mono,
                    font_size: first_run.font_size,
                    bold: false,
                    italic: false,
                },
                (origin_x + first_run.x, top_y + first_run.y + base),
                &mut self.glyph_blobs,
            ) {
                self.shaped_glyphs.extend(glyphs);
            }
        }
        for run in laid.runs {
            self.runs.push(LayoutRun {
                x: origin_x + run.x,
                y: top_y + run.y,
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
                y: top_y + rule.y,
                width: rule.width,
                thickness: rule.thickness,
            });
        }
        self.push_laid_math_vectors(
            (origin_x, top_y),
            (laid.glyphs, laid.paths, laid.rects, laid.strokes),
        );
        self.glyph_boxes.push(SourceGlyphBox {
            byte_start,
            byte_end,
            rect,
            is_rtl: false,
        });
        self.spoken_parts.push(laid.spoken_label);
        self.math_mls.push(laid.math_ml);
    }

    fn push_laid_math_vectors(
        &mut self,
        offset: (f64, f64),
        vectors: (
            Vec<MathGlyphItem>,
            Vec<MathPathItem>,
            Vec<MathRectItem>,
            Vec<MathStrokeSegment>,
        ),
    ) {
        let (origin_x, top_y) = offset;
        let (glyphs, paths, rects, strokes) = vectors;
        for mut g in glyphs {
            g.x += origin_x;
            g.y += top_y;
            self.math_glyphs.push(g);
        }
        for mut p in paths {
            p.x += origin_x;
            p.y += top_y;
            self.math_paths.push(p);
        }
        for mut r in rects {
            r.x += origin_x;
            r.y += top_y;
            self.math_rects.push(r);
        }
        for mut s in strokes {
            s.x0 += origin_x;
            s.y0 += top_y;
            s.x1 += origin_x;
            s.y1 += top_y;
            self.math_strokes.push(s);
        }
    }

    #[expect(clippy::cast_precision_loss, reason = "trailing newline count in card")]
    fn finish(mut self, max_width: f64) -> CardLayout {
        self.flush_pending_text();
        self.flush_parley_block();
        let trailing = count_trailing_blank_lines(self.source, self.last_content_end);
        if trailing > 0 {
            self.cursor_y += self.body_size() * PROSE_LINE_HEIGHT_EM * trailing as f64;
        }
        let max_y = self
            .runs
            .iter()
            .map(|r| r.y + r.height)
            .chain(self.pills.iter().map(|p| p.rect.y + p.rect.height))
            .chain(self.math_rects.iter().map(|r| r.y + r.height))
            .fold(self.cursor_y, f64::max);
        let max_x = self
            .runs
            .iter()
            .map(|r| r.x + r.width)
            .chain(self.pills.iter().map(|p| p.rect.x + p.rect.width))
            .chain(self.rules.iter().map(|r| r.x + r.width))
            .chain(self.math_rects.iter().map(|r| r.x + r.width))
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
            shaped_glyphs: self.shaped_glyphs,
            glyph_blobs: self.glyph_blobs,
            math_glyphs: self.math_glyphs,
            math_paths: self.math_paths,
            math_rects: self.math_rects,
            math_strokes: self.math_strokes,
            needed_fallback_scripts: self.needed_fallback_scripts,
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

fn is_escaped_dollar(frags: &[TextFrag], source: &str, buf_idx: usize) -> bool {
    let idx = frags.partition_point(|f| f.buf_end <= buf_idx);
    let Some(f) = frags.get(idx) else {
        return false;
    };
    if buf_idx < f.buf_start || buf_idx >= f.buf_end {
        return false;
    }
    if !f.is_one_to_one() {
        return source.get(f.orig_start..f.orig_end) == Some("\\$");
    }
    let orig_idx = f.orig_start.saturating_add(buf_idx - f.buf_start);
    let backslashes = source.as_bytes().get(..orig_idx).map_or(0, |prefix| {
        prefix.iter().rev().take_while(|&&b| b == b'\\').count()
    });
    backslashes % 2 == 1
}

fn split_math_segments<'a>(
    input: &'a str,
    frags: &[TextFrag],
    source: &str,
) -> Vec<TextSegment<'a>> {
    let mut out = Vec::new();
    let bytes = input.as_bytes();
    let mut i = 0_usize;
    let mut text_start = 0_usize;

    while let Some(&b) = bytes.get(i) {
        if b == b'$' && !is_escaped_dollar(frags, source, i) {
            let is_display =
                bytes.get(i + 1) == Some(&b'$') && !is_escaped_dollar(frags, source, i + 1);
            let delim_len = if is_display { 2 } else { 1 };
            if let Some(close_rel) =
                find_closing_dollar(bytes, i + delim_len, is_display, frags, source)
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

fn find_closing_dollar(
    bytes: &[u8],
    start: usize,
    display: bool,
    frags: &[TextFrag],
    source: &str,
) -> Option<usize> {
    let mut idx = start;
    while let Some(&b) = bytes.get(idx) {
        if b == b'$' && !is_escaped_dollar(frags, source, idx) {
            if display {
                if bytes.get(idx + 1) == Some(&b'$') && !is_escaped_dollar(frags, source, idx + 1) {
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
