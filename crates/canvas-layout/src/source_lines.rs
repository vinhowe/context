//! Source-line accounting and UTF-8/UTF-16 range mapping for 1:1 Focus-Swap vertical rhythm.
//!
//! Every `\n` in the Markdown source advances vertical layout by one canonical prose line box
//! (`base_font_size * PROSE_LINE_HEIGHT_EM`), matching Web `CodeMirror` 6 and iPad `UITextView`.

#[derive(Clone, Copy)]
pub(crate) struct TextFrag {
    pub(crate) buf_start: usize,
    pub(crate) buf_end: usize,
    pub(crate) orig_start: usize,
    pub(crate) orig_end: usize,
}

impl TextFrag {
    pub(crate) const fn is_one_to_one(self) -> bool {
        self.buf_end.saturating_sub(self.buf_start) == self.orig_end.saturating_sub(self.orig_start)
    }
}

/// Skip leading `\r` / `\n` / space / tab bytes from a container tag's start offset to locate its first token.
#[must_use]
pub(crate) fn skip_leading_whitespace(source: &str, start: usize) -> usize {
    let bytes = source.as_bytes();
    let mut i = start.min(bytes.len());
    while let Some(&b) = bytes.get(i) {
        if matches!(b, b'\n' | b'\r' | b' ' | b'\t') {
            i += 1;
        } else {
            break;
        }
    }
    i
}

/// Trim trailing `\r` / `\n` bytes from an exclusive source end offset without slicing/indexing.
#[must_use]
pub(crate) fn trim_trailing_line_breaks(source: &str, end: usize) -> usize {
    let bytes = source.as_bytes();
    let mut i = end.min(bytes.len());
    while i > 0 {
        let Some(&b) = bytes.get(i - 1) else {
            break;
        };
        if b == b'\n' || b == b'\r' {
            i -= 1;
        } else {
            break;
        }
    }
    i
}

fn count_newlines(bytes: &[u8]) -> usize {
    let mut count = 0_usize;
    for &b in bytes {
        if b == b'\n' {
            count += 1;
        }
    }
    count
}

/// Count blank source lines between the end of the previous content span and `next_start`.
///
/// When `prev_end` is `None`, every leading `\n` before `next_start` is a blank line.
/// Otherwise the first `\n` terminates the previous line (already flushed) and each extra `\n`
/// is a blank line.
#[must_use]
pub(crate) fn count_intervening_blank_lines(
    source: &str,
    prev_end: Option<usize>,
    next_start: usize,
) -> usize {
    let start = prev_end.unwrap_or(0).min(source.len());
    let end = next_start.min(source.len()).max(start);
    let newlines = count_newlines(source.as_bytes().get(start..end).unwrap_or(&[]));
    if prev_end.is_some() {
        newlines.saturating_sub(1)
    } else {
        newlines
    }
}

/// Count trailing empty lines at the end of `source` after `last_content_end`.
#[must_use]
pub(crate) fn count_trailing_blank_lines(source: &str, last_content_end: Option<usize>) -> usize {
    if let Some(end) = last_content_end {
        count_newlines(
            source
                .as_bytes()
                .get(end.min(source.len())..)
                .unwrap_or(&[]),
        )
    } else {
        let newlines = count_newlines(source.as_bytes());
        if newlines > 0 { newlines + 1 } else { 0 }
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

pub(crate) fn map_non_one_to_one_slice(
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

pub(crate) fn map_frag_subrange(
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

pub(crate) fn map_frags_range(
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

pub(crate) fn byte_to_utf16(text: &str, byte_idx: usize) -> usize {
    let safe = floor_char_boundary(text, byte_idx);
    text.get(..safe)
        .map_or(0, |prefix| prefix.encode_utf16().count())
}
