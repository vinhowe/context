use crate::math::{MathGlyphItem, MathLayouter, MathPathItem, MathRectItem, MathStrokeSegment};
use crate::metrics::{FontSpec, baseline_from_top_for_font, measure_text, measure_text_styled};
use crate::parley_shaper::{
    BlockShapeParams, FontBlobMap, InlinePiece, ParleyShaper, ShapedGlyph, ShapedOutput,
    script_mask_for_char,
};
use canvas_math::Rect;
use canvas_schema::{CardChrome, CardStyle, TextAlign, TextFont, TextSizing};
use pulldown_cmark::{Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use serde::{Deserialize, Serialize};

const CARD_PAD_X: f64 = 16.0;
const CARD_PAD_Y: f64 = 14.0;
const LOOSE_PAD_X: f64 = 2.0;
const LOOSE_PAD_Y: f64 = 0.0;
/// CSS `line-height: 1.4` shared across Rust layout, Web `CodeMirror`, and iPad `UITextView`
/// so every voice (including Comic Relief's 1.395em natural line height) gets non-negative
/// half-leading and identical baselines across edit and at-rest states.
pub(crate) const PROSE_LINE_HEIGHT_EM: f64 = 1.4;
pub(crate) const PROSE_HALF_LEAD_EM: f64 = (PROSE_LINE_HEIGHT_EM - 1.0) * 0.5;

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
        let raw_frac = if hit.rect.width > 1.0 {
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
/// When `shaper` has the card's voice fonts registered, prose, headings, lists, and inline code
/// are shaped with `parley 0.13.0` (`harfrust` + `skrifa`), emitting GPU-ready [`ShapedGlyph`]
/// runs alongside exact `SourceGlyphBox` caret mappings and Focus-Swap bounds.
#[must_use]
pub fn layout_card_styled_with_context(
    markdown: &str,
    max_width: f64,
    style: &CardStyle,
    shaper: Option<&mut ParleyShaper>,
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
    ctx.refresh_parley_ready();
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
    start_shaped_glyph: usize,
    start_math_glyph: usize,
    start_math_path: usize,
    start_math_rect: usize,
    start_math_stroke: usize,
}

#[derive(Clone, Copy)]
struct TextFrag {
    buf_start: usize,
    buf_end: usize,
    orig_start: usize,
    orig_end: usize,
}

impl TextFrag {
    const fn is_one_to_one(self) -> bool {
        self.buf_end.saturating_sub(self.buf_start) == self.orig_end.saturating_sub(self.orig_start)
    }
}

struct LayoutBuilder<'a> {
    source: &'a str,
    inner_w: f64,
    pad_x: f64,
    pad_y: f64,
    style: CardStyle,
    shaper: Option<&'a mut ParleyShaper>,
    use_parley: bool,
    math: &'a dyn MathLayouter,
    cursor_x: f64,
    cursor_y: f64,
    max_content_x: f64,
    pending_block_gap: f64,
    has_emitted_content: bool,
    indent: f64,
    list_stack: Vec<ListLevel>,
    pending_item_marker: Option<PendingItemMarker>,
    inline_flags: InlineStyleFlags,
    heading: Option<u8>,
    first_heading: Option<u8>,
    line: LineState,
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
        shaper: Option<&'a mut ParleyShaper>,
        math: &'a dyn MathLayouter,
    ) -> Self {
        let (inner_w, pad_x, pad_y) = dims;
        Self {
            source,
            inner_w,
            pad_x,
            pad_y,
            style,
            shaper,
            use_parley: false,
            math,
            cursor_x: pad_x,
            cursor_y: pad_y,
            max_content_x: pad_x,
            pending_block_gap: 0.0,
            has_emitted_content: false,
            indent: 0.0,
            list_stack: Vec::new(),
            pending_item_marker: None,
            inline_flags: InlineStyleFlags::default(),
            heading: None,
            first_heading: None,
            line: LineState::default(),
            pending_text: String::new(),
            pending_frags: Vec::new(),
            pending_pieces: Vec::new(),
            runs: Vec::new(),
            rules: Vec::new(),
            pills: Vec::new(),
            glyph_boxes: Vec::new(),
            shaped_glyphs: Vec::new(),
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

    fn refresh_parley_ready(&mut self) {
        let style = self.style;
        self.use_parley = self
            .shaper
            .as_deref_mut()
            .is_some_and(|s| s.ready_for_style(style));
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
            Event::Start(tag) => self.on_start(tag),
            Event::End(tag) => self.on_end(*tag),
            Event::InlineMath(latex) => self.emit_math(latex.as_ref(), false, byte_start, byte_end),
            Event::DisplayMath(latex) => self.emit_math(latex.as_ref(), true, byte_start, byte_end),
            Event::Code(code) => self.emit_inline_code(code.as_ref(), byte_start, byte_end),
            Event::SoftBreak => {
                if self.style.sizing == TextSizing::AutoWidth {
                    self.flush_active_block(0.0);
                } else if self.use_parley {
                    self.push_parley_space(byte_start, byte_end);
                } else {
                    self.emit_space();
                }
            }
            Event::HardBreak => self.flush_active_block(0.0),
            Event::TaskListMarker(checked) => {
                let marker = if *checked { "[x]" } else { "[ ]" };
                if let Some(pending) = &mut self.pending_item_marker {
                    marker.clone_into(&mut pending.text);
                } else {
                    self.emit_plain_words(marker, byte_start, byte_end);
                    if self.use_parley {
                        self.push_parley_space(byte_end, byte_end);
                    } else {
                        self.emit_space();
                    }
                }
            }
            Event::Rule => {
                self.flush_active_block(4.0);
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
        if self.pending_text.is_empty() {
            self.pending_frags.clear();
            return;
        }
        let text = core::mem::take(&mut self.pending_text);
        let frags = core::mem::take(&mut self.pending_frags);
        self.emit_text_with_math(&text, &frags);
    }

    fn flush_open_block_line(&mut self, gap: f64) {
        if self.use_parley {
            if !self.pending_pieces.is_empty() || self.pending_item_marker.is_some() {
                self.flush_parley_block(gap);
            }
        } else {
            self.ensure_item_marker_emitted();
            if self.line.has_content {
                self.flush_line(gap);
            }
        }
    }

    fn on_start(&mut self, tag: &Tag<'_>) {
        match tag {
            Tag::Paragraph => {
                if self.use_parley {
                    if !self.pending_pieces.is_empty() {
                        self.flush_parley_block(8.0);
                    }
                } else if self.line.has_content {
                    self.flush_line(8.0);
                }
            }
            Tag::Heading { level, .. } => {
                if self.use_parley {
                    if !self.pending_pieces.is_empty() {
                        self.flush_parley_block(8.0);
                    }
                } else if self.line.has_content {
                    self.flush_line(8.0);
                }
                let lvl = heading_num(*level);
                self.heading = Some(lvl);
                if self.first_heading.is_none() {
                    self.first_heading = Some(lvl);
                }
                self.inline_flags.bold = true;
            }
            Tag::BlockQuote(_) | Tag::CodeBlock(_) => {
                if self.use_parley {
                    if !self.pending_pieces.is_empty() {
                        self.flush_parley_block(6.0);
                    }
                } else if self.line.has_content {
                    self.flush_line(6.0);
                }
            }
            Tag::Strong => self.inline_flags.bold = true,
            Tag::Emphasis => self.inline_flags.italic = true,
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
                self.flush_active_block(8.0);
                self.heading = None;
                self.inline_flags.bold = false;
            }
            TagEnd::Paragraph => self.flush_active_block(8.0),
            TagEnd::BlockQuote(_) | TagEnd::CodeBlock => self.flush_active_block(6.0),
            TagEnd::Strong => self.inline_flags.bold = false,
            TagEnd::Emphasis => self.inline_flags.italic = false,
            TagEnd::List(_) => {
                self.flush_active_block(4.0);
                if let Some(level) = self.list_stack.pop() {
                    self.indent = level.parent_indent;
                } else {
                    self.indent = (self.indent - 16.0).max(0.0);
                }
                self.cursor_x = self.pad_x + self.indent;
            }
            TagEnd::Item => self.flush_active_block(3.0),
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
                bold: self.inline_flags.bold,
                italic: self.inline_flags.italic,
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

    fn flush_active_block(&mut self, extra_gap: f64) {
        if self.use_parley {
            self.flush_parley_block(extra_gap);
        } else {
            self.ensure_item_marker_emitted();
            self.flush_line(extra_gap);
        }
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

    fn flush_parley_block(&mut self, extra_gap: f64) {
        let pieces = core::mem::take(&mut self.pending_pieces);
        let marker = self.pending_item_marker.take();
        if pieces.is_empty() && marker.is_none() {
            if extra_gap > 0.0 && self.has_emitted_content {
                self.pending_block_gap = self.pending_block_gap.max(extra_gap);
            }
            return;
        }
        self.apply_pending_block_gap();
        let params = BlockShapeParams {
            style: self.style,
            base_font_size: self.body_size(),
            pad_x: self.pad_x,
            indent: marker.as_ref().map_or(self.indent, |m| m.indent),
            inner_w: self.inner_w,
            cursor_y: self.cursor_y,
            marker: marker
                .as_ref()
                .map(|m| (m.text.as_str(), m.parent_indent)),
        };
        let pill_start_idx = self.pills.len();
        let res = if let Some(shaper) = self.shaper.as_deref_mut() {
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
            shaper.shape_paragraph(self.source, &pieces, params, &mut out)
        } else {
            return;
        };
        self.shape_fallback_pill_glyphs(pill_start_idx);
        self.needed_fallback_scripts |= res.needed_fallback_scripts;
        if res.emitted_content {
            self.cursor_y = res.next_y;
            self.max_content_x = self.max_content_x.max(res.max_right_x);
            self.has_emitted_content = true;
            self.pending_block_gap = self.pending_block_gap.max(extra_gap);
        } else if extra_gap > 0.0 && self.has_emitted_content {
            self.pending_block_gap = self.pending_block_gap.max(extra_gap);
        }
        self.cursor_x = self.pad_x + self.indent;
        self.reset_line_start_indices();
    }

    fn shape_fallback_pill_glyphs(&mut self, pill_start_idx: usize) {
        let Some(shaper) = self.shaper.as_deref_mut() else {
            return;
        };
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
                if let Some((_, glyphs)) = shaper.shape_inline_fragment_with_blobs(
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

    fn reset_line_start_indices(&mut self) {
        self.line.start_run = self.runs.len();
        self.line.start_rule = self.rules.len();
        self.line.start_pill = self.pills.len();
        self.line.start_box = self.glyph_boxes.len();
        self.line.start_shaped_glyph = self.shaped_glyphs.len();
        self.line.start_math_glyph = self.math_glyphs.len();
        self.line.start_math_path = self.math_paths.len();
        self.line.start_math_rect = self.math_rects.len();
        self.line.start_math_stroke = self.math_strokes.len();
    }

    fn flush_line(&mut self, extra_gap: f64) {
        if self.line.has_content {
            self.max_content_x = self.max_content_x.max(self.cursor_x);
            let baseline_y = self.cursor_y + self.line.ascent;
            let align_dx = self.line_align_dx();
            self.shift_line_items(align_dx, baseline_y);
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
            start_shaped_glyph: self.shaped_glyphs.len(),
            start_math_glyph: self.math_glyphs.len(),
            start_math_path: self.math_paths.len(),
            start_math_rect: self.math_rects.len(),
            start_math_stroke: self.math_strokes.len(),
        };
    }

    fn shift_line_items(&mut self, align_dx: f64, baseline_y: f64) {
        for run in self
            .runs
            .get_mut(self.line.start_run..)
            .into_iter()
            .flatten()
        {
            run.x += align_dx;
            run.y += baseline_y;
        }
        for rule in self
            .rules
            .get_mut(self.line.start_rule..)
            .into_iter()
            .flatten()
        {
            rule.x += align_dx;
            rule.y += baseline_y;
        }
        for pill in self
            .pills
            .get_mut(self.line.start_pill..)
            .into_iter()
            .flatten()
        {
            pill.rect.x += align_dx;
            pill.rect.y += baseline_y;
        }
        for b in self
            .glyph_boxes
            .get_mut(self.line.start_box..)
            .into_iter()
            .flatten()
        {
            b.rect.x += align_dx;
            b.rect.y += baseline_y;
        }
        for g in self
            .shaped_glyphs
            .get_mut(self.line.start_shaped_glyph..)
            .into_iter()
            .flatten()
        {
            g.x += align_dx;
            g.y += baseline_y;
        }
        for g in self
            .math_glyphs
            .get_mut(self.line.start_math_glyph..)
            .into_iter()
            .flatten()
        {
            g.x += align_dx;
            g.y += baseline_y;
        }
        for p in self
            .math_paths
            .get_mut(self.line.start_math_path..)
            .into_iter()
            .flatten()
        {
            p.x += align_dx;
            p.y += baseline_y;
        }
        for r in self
            .math_rects
            .get_mut(self.line.start_math_rect..)
            .into_iter()
            .flatten()
        {
            r.x += align_dx;
            r.y += baseline_y;
        }
        for s in self
            .math_strokes
            .get_mut(self.line.start_math_stroke..)
            .into_iter()
            .flatten()
        {
            s.x0 += align_dx;
            s.y0 += baseline_y;
            s.x1 += align_dx;
            s.y1 += baseline_y;
        }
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
        if self.use_parley {
            self.pending_pieces.push(InlinePiece::InlineCode {
                code: code.to_owned(),
                byte_start,
                byte_end,
                font_size,
            });
            return;
        }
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
            is_rtl: false,
        });
        self.spoken_parts.push(code.to_owned());
        self.cursor_x += width + 1.5;
    }

    fn emit_text_with_math(&mut self, text: &str, frags: &[TextFrag]) {
        for seg in split_math_segments(text, frags, self.source) {
            match seg.kind {
                SegmentKind::Text => {
                    for frag in frags {
                        if frag.buf_end <= seg.rel_start || frag.buf_start >= seg.rel_end {
                            continue;
                        }
                        let sub_buf_start = frag.buf_start.max(seg.rel_start);
                        let sub_buf_end = frag.buf_end.min(seg.rel_end);
                        let Some(sub_text) = text.get(sub_buf_start..sub_buf_end) else {
                            continue;
                        };
                        let (orig_start, orig_end) =
                            map_frag_subrange(self.source, *frag, sub_buf_start, sub_buf_end);
                        self.emit_plain_words(sub_text, orig_start, orig_end);
                    }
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

    fn emit_plain_words(&mut self, text: &str, base_offset: usize, end_offset: usize) {
        let font_size = self.current_font_size();
        let kind = self.current_run_kind();
        if self.use_parley {
            if !text.is_empty() {
                self.pending_pieces.push(InlinePiece::Text {
                    text: text.to_owned(),
                    byte_start: base_offset,
                    byte_end: end_offset,
                    font_size,
                    kind,
                    bold: self.inline_flags.bold,
                    italic: self.inline_flags.italic,
                });
            }
            return;
        }
        let base = baseline_from_top_for_font(kind, self.style.font, font_size);
        let line_ascent = base + font_size * PROSE_HALF_LEAD_EM;
        let line_descent = font_size * PROSE_LINE_HEIGHT_EM - line_ascent;
        let is_one_to_one = end_offset.saturating_sub(base_offset) == text.len();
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
                            bold: self.inline_flags.bold,
                            italic: self.inline_flags.italic,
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
                    let rel_start = line_offset.saturating_add(cursor);
                    let rel_end = rel_start.saturating_add(trimmed.len());
                    let (b_start, b_end) = if is_one_to_one {
                        (
                            base_offset.saturating_add(rel_start),
                            base_offset.saturating_add(rel_end),
                        )
                    } else {
                        map_non_one_to_one_slice(
                            self.source,
                            (base_offset, end_offset),
                            text.len(),
                            (rel_start, rel_end),
                        )
                    };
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
                        is_rtl: false,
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
            && last.bold == self.inline_flags.bold
            && last.italic == self.inline_flags.italic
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
            bold: self.inline_flags.bold,
            italic: self.inline_flags.italic,
            kind,
            text: trimmed.to_owned(),
            byte_start,
            byte_end,
        });
    }

    fn emit_math(&mut self, latex: &str, display: bool, byte_start: usize, byte_end: usize) {
        let laid = self
            .math
            .layout_math_sized(latex, display, self.current_font_size());
        if !display && self.use_parley {
            self.pending_pieces.push(InlinePiece::InlineMath {
                laid,
                byte_start,
                byte_end,
            });
            return;
        }
        if display {
            self.flush_active_block(6.0);
        } else {
            self.ensure_item_marker_emitted();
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
        let laid_width = laid.width;
        let laid_height = laid.height;
        let laid_baseline = laid.baseline;
        self.push_laid_math(laid, origin_x, (byte_start, byte_end));
        let descent = (laid_height - laid_baseline).max(self.body_size() * 0.35);
        self.record_line_metrics(laid_baseline + 2.0, descent);
        self.line.has_body_content = true;
        if display {
            self.max_content_x = self.max_content_x.max(origin_x + laid_width);
            self.flush_line(8.0);
        } else {
            self.cursor_x = origin_x + laid_width + 1.5;
        }
    }

    fn push_laid_math(
        &mut self,
        laid: crate::math::MathLayout,
        origin_x: f64,
        byte_range: (usize, usize),
    ) {
        let (byte_start, byte_end) = byte_range;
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
        for run in &laid.runs {
            self.runs.push(LayoutRun {
                x: origin_x + run.x,
                y: rel_top + run.y,
                width: run.width,
                height: run.height,
                font_size: run.font_size,
                bold: false,
                italic: run.italic,
                kind: run_kind,
                text: run.text.clone(),
                byte_start,
                byte_end,
            });
        }
        if laid.is_fallback
            && let Some(shaper) = self.shaper.as_deref_mut()
            && let Some(first_run) = laid.runs.first()
        {
            let base = baseline_from_top_for_font(
                RunKind::MathFallback,
                self.style.font,
                first_run.font_size,
            );
            if let Some((_, glyphs)) = shaper.shape_inline_fragment_with_blobs(
                &first_run.text,
                FontSpec {
                    kind: RunKind::MathFallback,
                    font: TextFont::Mono,
                    font_size: first_run.font_size,
                    bold: false,
                    italic: false,
                },
                (origin_x + first_run.x, rel_top + first_run.y + base),
                &mut self.glyph_blobs,
            ) {
                self.shaped_glyphs.extend(glyphs);
            }
        }
        for rule in laid.rules {
            self.rules.push(LayoutRule {
                x: origin_x + rule.x,
                y: rel_top + rule.y,
                width: rule.width,
                thickness: rule.thickness,
            });
        }
        self.push_laid_math_vectors(
            (origin_x, rel_top),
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
        let (origin_x, rel_top) = offset;
        let (glyphs, paths, rects, strokes) = vectors;
        for mut g in glyphs {
            g.x += origin_x;
            g.y += rel_top;
            self.math_glyphs.push(g);
        }
        for mut p in paths {
            p.x += origin_x;
            p.y += rel_top;
            self.math_paths.push(p);
        }
        for mut r in rects {
            r.x += origin_x;
            r.y += rel_top;
            self.math_rects.push(r);
        }
        for mut s in strokes {
            s.x0 += origin_x;
            s.y0 += rel_top;
            s.x1 += origin_x;
            s.y1 += rel_top;
            self.math_strokes.push(s);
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
        self.flush_active_block(0.0);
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
        let needed_fallback_scripts = if self.use_parley {
            self.needed_fallback_scripts
        } else {
            self.source
                .chars()
                .fold(0_u32, |mask, ch| mask | script_mask_for_char(ch))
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
            needed_fallback_scripts,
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

pub(crate) fn floor_char_boundary(text: &str, idx: usize) -> usize {
    let mut safe = idx.min(text.len());
    while safe > 0 && !text.is_char_boundary(safe) {
        safe -= 1;
    }
    safe
}

pub(crate) fn ceil_char_boundary(text: &str, idx: usize) -> usize {
    let mut safe = idx.min(text.len());
    while safe < text.len() && !text.is_char_boundary(safe) {
        safe += 1;
    }
    safe
}

fn map_non_one_to_one_slice(
    source: &str,
    orig_bounds: (usize, usize),
    buf_len: usize,
    sub_bounds: (usize, usize),
) -> (usize, usize) {
    let (orig_start, orig_end) = orig_bounds;
    let (rel_start, rel_end) = sub_bounds;
    if rel_start == 0 && rel_end >= buf_len {
        return (orig_start, orig_end);
    }
    let orig_len = orig_end.saturating_sub(orig_start);
    let est_start = if buf_len > 0 {
        orig_start.saturating_add(rel_start.saturating_mul(orig_len) / buf_len)
    } else {
        orig_start
    };
    let est_end = if buf_len > 0 {
        orig_start.saturating_add(rel_end.saturating_mul(orig_len).div_ceil(buf_len))
    } else {
        orig_end
    };
    let bs = floor_char_boundary(source, est_start).clamp(orig_start, orig_end);
    let be = ceil_char_boundary(source, est_end).clamp(bs, orig_end);
    (bs, be)
}

fn map_frag_subrange(
    source: &str,
    frag: TextFrag,
    sub_buf_start: usize,
    sub_buf_end: usize,
) -> (usize, usize) {
    if frag.is_one_to_one() {
        let rel_start = sub_buf_start.saturating_sub(frag.buf_start);
        let rel_end = sub_buf_end.saturating_sub(frag.buf_start);
        let os = frag.orig_start.saturating_add(rel_start).min(frag.orig_end);
        let oe = frag
            .orig_start
            .saturating_add(rel_end)
            .min(frag.orig_end)
            .max(os);
        return (os, oe);
    }
    let buf_len = frag.buf_end.saturating_sub(frag.buf_start);
    let rel_start = sub_buf_start.saturating_sub(frag.buf_start);
    let rel_end = sub_buf_end.saturating_sub(frag.buf_start);
    map_non_one_to_one_slice(
        source,
        (frag.orig_start, frag.orig_end),
        buf_len,
        (rel_start, rel_end),
    )
}

fn map_frags_range(
    source: &str,
    frags: &[TextFrag],
    buf_start: usize,
    buf_end: usize,
) -> (usize, usize) {
    let start_frag = frags
        .iter()
        .find(|f| f.buf_end > buf_start)
        .or_else(|| frags.last());
    let end_frag = frags
        .iter()
        .rfind(|f| f.buf_start < buf_end)
        .or_else(|| frags.first());
    let os = start_frag.map_or(0, |f| {
        if f.is_one_to_one() {
            f.orig_start
                .saturating_add(buf_start.saturating_sub(f.buf_start))
                .min(f.orig_end)
        } else {
            floor_char_boundary(source, f.orig_start)
        }
    });
    let oe = end_frag.map_or(os, |f| {
        if f.is_one_to_one() {
            f.orig_start
                .saturating_add(buf_end.saturating_sub(f.buf_start))
                .min(f.orig_end)
        } else {
            ceil_char_boundary(source, f.orig_end)
        }
    });
    (os, oe.max(os))
}

fn byte_to_utf16(text: &str, byte_idx: usize) -> usize {
    let safe = floor_char_boundary(text, byte_idx);
    text.get(..safe)
        .map_or(0, |prefix| prefix.encode_utf16().count())
}
