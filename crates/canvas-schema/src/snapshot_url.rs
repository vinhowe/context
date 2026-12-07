//! Validation helpers for widget snapshot data URLs and safe `http(s)` link URLs.

const MAX_WIDGET_SNAPSHOT_BYTES: usize = 512 * 1024;
const MAX_LINK_URL_BYTES: usize = 4096;

/// Validate that `url` is a bounded `http://` or `https://` URL with a non-empty host and no control chars.
#[must_use]
pub fn is_valid_http_link_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_LINK_URL_BYTES {
        return false;
    }
    if trimmed.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return false;
    }
    let Some(rest) = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
    else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or("");
    let host = host_port.split(':').next().unwrap_or("");
    !host.is_empty() && host.len() <= 253 && host.contains('.')
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_lossy(input: &str) -> String {
    let mut out = Vec::with_capacity(input.len());
    let mut bytes = input.bytes();
    while let Some(b) = bytes.next() {
        if b == b'%' {
            let mut look = bytes.clone();
            if let (Some(h1), Some(h2)) = (look.next(), look.next())
                && let (Some(d1), Some(d2)) = (hex_nibble(h1), hex_nibble(h2))
            {
                out.push((d1 << 4) | d2);
                bytes = look;
                continue;
            }
        }
        out.push(b);
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[derive(Clone, Copy)]
enum EventAttrState {
    Boundary,
    Word,
    SawO,
    InName(usize),
    AfterSpace,
}

fn step_event_attr_state(state: EventAttrState, b: u8) -> Option<EventAttrState> {
    let is_boundary = !b.is_ascii_alphanumeric() && b != b'_' && b != b'-';
    match state {
        EventAttrState::Boundary | EventAttrState::AfterSpace if b == b'o' => {
            Some(EventAttrState::SawO)
        }
        EventAttrState::SawO if b == b'n' => Some(EventAttrState::InName(0)),
        EventAttrState::InName(n) if b.is_ascii_lowercase() => Some(EventAttrState::InName(n + 1)),
        EventAttrState::InName(n) if n > 0 && b == b'=' => None,
        EventAttrState::InName(n) if n > 0 && b.is_ascii_whitespace() => {
            Some(EventAttrState::AfterSpace)
        }
        EventAttrState::AfterSpace if b == b'=' => None,
        EventAttrState::AfterSpace if b.is_ascii_whitespace() => Some(EventAttrState::AfterSpace),
        _ if is_boundary => Some(EventAttrState::Boundary),
        _ => Some(EventAttrState::Word),
    }
}

pub(crate) fn has_event_handler_attr(lower: &str) -> bool {
    let mut state = EventAttrState::Boundary;
    for b in lower.bytes() {
        let Some(next) = step_event_attr_state(state, b) else {
            return true;
        };
        state = next;
    }
    false
}

pub(crate) fn has_xml_ns_prefix_tag(lower: &str) -> bool {
    let bytes = lower.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes.get(i).copied() == Some(b'<') {
            let mut j = i + 1;
            if bytes.get(j).copied() == Some(b'/') {
                j += 1;
            }
            let start = j;
            while let Some(b) = bytes.get(j).copied()
                && (b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            {
                j += 1;
            }
            if j > start && bytes.get(j).copied() == Some(b':') {
                return true;
            }
        }
        i += 1;
    }
    false
}

fn is_safe_svg_fragment(lower: &str) -> bool {
    !lower.contains("<script")
        && !lower.contains("<foreignobject")
        && !lower.contains("<iframe")
        && !lower.contains("<object")
        && !lower.contains("<embed")
        && !lower.contains("<use")
        && !lower.contains("<set")
        && !lower.contains("<animate")
        && !lower.contains("xmlns:")
        && !has_xml_ns_prefix_tag(lower)
        && !lower.contains("&#")
        && !lower.contains("javascript:")
        && !lower.contains("vbscript:")
        && !lower.contains("data:text/html")
        && !lower.contains("text/html")
        && !has_event_handler_attr(lower)
}

fn is_safe_inline_svg_header(header_lower: &str) -> bool {
    let mut parts = header_lower
        .split(';')
        .map(|part| part.trim_matches(|c: char| c.is_ascii_whitespace()));
    parts.next() == Some("data:image/svg+xml")
        && parts.all(|param| !param.contains("base64") && matches!(param, "charset=utf-8" | "utf8"))
}

/// Validate that a widget snapshot data URL is a safe, bounded PNG/JPEG/WEBP or non-script inline SVG payload.
#[must_use]
pub fn is_safe_widget_snapshot_url(url: &str) -> bool {
    if url.is_empty() || url.len() > MAX_WIDGET_SNAPSHOT_BYTES {
        return false;
    }
    let Some((header, payload)) = url.split_once(',') else {
        return false;
    };
    if payload.is_empty() {
        return false;
    }
    let header_lower = header.to_ascii_lowercase();
    let is_safe_raster = matches!(
        header_lower.as_str(),
        "data:image/png;base64"
            | "data:image/jpeg;base64"
            | "data:image/webp;base64"
            | "data:image/avif;base64"
    );
    if is_safe_raster {
        return payload
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='));
    }
    if !is_safe_inline_svg_header(&header_lower) {
        return false;
    }
    if !is_safe_svg_fragment(&payload.to_ascii_lowercase()) {
        return false;
    }
    let mut cur = payload.to_owned();
    for _ in 0..3 {
        let next = percent_decode_lossy(&cur);
        if next == cur {
            break;
        }
        if !is_safe_svg_fragment(&next.to_ascii_lowercase()) {
            return false;
        }
        cur = next;
    }
    true
}
