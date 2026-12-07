//! Pure HTML `<head>` metadata & `<link rel="icon">` extractor shared by `/api/favicon` and `/api/unfurl`.
//! Also extracts embedded PNG frames from Windows `.ico` containers so GPU decoders stay PNG/JPEG/WebP-only.

/// Extracted metadata from an HTML document's `<head>`.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct HtmlPageMeta {
    pub title: Option<String>,
    pub description: Option<String>,
    pub provider: Option<String>,
    pub image_url: Option<String>,
    pub icon_urls: Vec<String>,
}

#[derive(Default)]
struct MetaAccum {
    og_title: Option<String>,
    og_desc: Option<String>,
    meta_desc: Option<String>,
    apple_icons: Vec<String>,
    std_icons: Vec<String>,
}

/// Parse `<title>`, `<meta>`, and `<link>` icon candidates from the first 64 KiB of HTML.
#[must_use]
pub fn parse_html_head_meta(html: &str, base_url: &str) -> HtmlPageMeta {
    let head_slice = slice_head_region(html);
    let mut meta = HtmlPageMeta {
        title: extract_title_text(head_slice),
        ..Default::default()
    };
    let mut acc = MetaAccum::default();

    for tag in iter_html_tags(head_slice) {
        match tag_name(tag).as_str() {
            "meta" => collect_meta_tag(tag, base_url, &mut meta, &mut acc),
            "link" => collect_link_icon_tag(tag, base_url, &mut acc),
            _ => {}
        }
    }
    if let Some(t) = acc.og_title {
        meta.title = Some(t);
    }
    meta.description = acc.og_desc.or(acc.meta_desc);
    meta.icon_urls = order_icon_candidates(acc.apple_icons, acc.std_icons);
    meta
}

fn collect_meta_tag(tag: &str, base_url: &str, meta: &mut HtmlPageMeta, acc: &mut MetaAccum) {
    let key = get_attr(tag, "property")
        .or_else(|| get_attr(tag, "name"))
        .map(|s| s.to_ascii_lowercase());
    let Some(val) = get_attr(tag, "content").map(|s| decode_html_entities(&s)) else {
        return;
    };
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return;
    }
    match key.as_deref() {
        Some("og:title" | "twitter:title") if acc.og_title.is_none() => {
            acc.og_title = Some(truncate_chars(trimmed, 180));
        }
        Some("og:description" | "twitter:description") if acc.og_desc.is_none() => {
            acc.og_desc = Some(truncate_chars(trimmed, 320));
        }
        Some("description") if acc.meta_desc.is_none() => {
            acc.meta_desc = Some(truncate_chars(trimmed, 320));
        }
        Some("og:site_name") if meta.provider.is_none() => {
            meta.provider = Some(truncate_chars(trimmed, 80));
        }
        Some("og:image" | "twitter:image") if meta.image_url.is_none() => {
            meta.image_url = resolve_url(base_url, trimmed);
        }
        _ => {}
    }
}

fn collect_link_icon_tag(tag: &str, base_url: &str, acc: &mut MetaAccum) {
    let Some(rel) = get_attr(tag, "rel").map(|s| s.to_ascii_lowercase()) else {
        return;
    };
    let Some(href) = get_attr(tag, "href") else {
        return;
    };
    let Some(resolved) = resolve_url(base_url, href.trim()) else {
        return;
    };
    let tokens: Vec<&str> = rel.split_whitespace().collect();
    if tokens.contains(&"apple-touch-icon") || tokens.contains(&"apple-touch-icon-precomposed") {
        acc.apple_icons.push(resolved);
    } else if tokens.contains(&"icon") {
        acc.std_icons.push(resolved);
    }
}

fn order_icon_candidates(apple_icons: Vec<String>, std_icons: Vec<String>) -> Vec<String> {
    let mut ordered = Vec::new();
    for url in std_icons.iter().chain(&apple_icons) {
        let lower = url.to_ascii_lowercase();
        if (lower.contains(".png") || lower.contains(".webp") || lower.contains(".jpg"))
            && !ordered.contains(url)
        {
            ordered.push(url.clone());
        }
    }
    for url in apple_icons.into_iter().chain(std_icons) {
        if !url.to_ascii_lowercase().ends_with(".svg") && !ordered.contains(&url) {
            ordered.push(url);
        }
    }
    ordered
}

/// If `bytes` is a Windows `.ico` container carrying an embedded PNG image, extract the largest PNG slice.
#[must_use]
pub fn extract_png_from_ico(bytes: &[u8]) -> Option<&[u8]> {
    if bytes.len() < 22 || bytes.get(..4) != Some(&[0, 0, 1, 0]) {
        return None;
    }
    let count = usize::from(u16::from_le_bytes([*bytes.get(4)?, *bytes.get(5)?]));
    let mut best: Option<&[u8]> = None;
    for i in 0..count.min(16) {
        let off = 6 + i * 16;
        let entry = bytes.get(off..off + 16)?;
        let size_bytes: [u8; 4] = entry.get(8..12)?.try_into().ok()?;
        let off_bytes: [u8; 4] = entry.get(12..16)?.try_into().ok()?;
        let size = u32::from_le_bytes(size_bytes) as usize;
        let img_off = u32::from_le_bytes(off_bytes) as usize;
        let end = img_off.checked_add(size)?;
        let slice = bytes.get(img_off..end)?;
        if slice.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a])
            && best.is_none_or(|prev| slice.len() > prev.len())
        {
            best = Some(slice);
        }
    }
    best
}

/// Resolve a relative or protocol-relative URL against an `http(s)` `base_url`.
#[must_use]
pub fn resolve_url(base_url: &str, raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with("data:") || trimmed.starts_with("javascript:") {
        return None;
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        return Some(trimmed.to_owned());
    }
    let (scheme, rest) = base_url.split_once("://")?;
    if !matches!(scheme, "http" | "https") {
        return None;
    }
    if let Some(proto_rel) = trimmed.strip_prefix("//") {
        return Some(format!("{scheme}://{proto_rel}"));
    }
    let origin_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let origin = format!("{scheme}://{}", rest.get(..origin_end)?);
    if trimmed.starts_with('/') {
        return Some(format!("{origin}{trimmed}"));
    }
    let path_part = rest.get(origin_end..).unwrap_or("/");
    let clean_path = path_part.split(['?', '#']).next().unwrap_or("/");
    let dir = match clean_path.rfind('/') {
        Some(idx) => clean_path.get(..=idx).unwrap_or("/"),
        None => "/",
    };
    Some(format!("{origin}{dir}{trimmed}"))
}

fn slice_head_region(html: &str) -> &str {
    let mut cap = html.len().min(65_536);
    while cap > 0 && !html.is_char_boundary(cap) {
        cap -= 1;
    }
    let bounded = html.get(..cap).unwrap_or(html);
    let lower = bounded.to_ascii_lowercase();
    if let Some(end) = lower.find("</head>") {
        bounded.get(..end).unwrap_or(bounded)
    } else {
        bounded
    }
}

fn extract_title_text(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let after_open = html.get(start..)?.find('>')? + start + 1;
    let end_rel = lower.get(after_open..)?.find("</title>")?;
    let raw = html.get(after_open..after_open + end_rel)?;
    let decoded = decode_html_entities(raw);
    let normalized: String = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    (!normalized.is_empty()).then(|| truncate_chars(&normalized, 180))
}

fn iter_html_tags(html: &str) -> Vec<&str> {
    let mut tags = Vec::new();
    let mut rest = html;
    while let Some(lt) = rest.find('<') {
        let after = rest.get(lt + 1..).unwrap_or("");
        let Some(gt) = after.find('>') else {
            break;
        };
        if let Some(tag) = after.get(..gt)
            && !tag.starts_with('!')
            && !tag.starts_with('/')
        {
            tags.push(tag);
        }
        rest = after.get(gt + 1..).unwrap_or("");
    }
    tags
}

fn tag_name(tag: &str) -> String {
    tag.split(|c: char| c.is_ascii_whitespace() || c == '/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn get_attr(tag: &str, name: &str) -> Option<String> {
    let bytes = tag.as_bytes();
    let mut i = bytes
        .iter()
        .position(|b| b.is_ascii_whitespace() || *b == b'/')
        .unwrap_or(bytes.len());
    while i < bytes.len() {
        while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
            i += 1;
        }
        let key_start = i;
        while bytes
            .get(i)
            .is_some_and(|b| !b.is_ascii_whitespace() && *b != b'=' && *b != b'/')
        {
            i += 1;
        }
        let key = tag.get(key_start..i).unwrap_or("");
        while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
            i += 1;
        }
        if bytes.get(i) != Some(&b'=') {
            i += 1;
            continue;
        }
        i += 1;
        let val = read_attr_value(tag, bytes, &mut i);
        if key.eq_ignore_ascii_case(name) {
            return Some(val.to_owned());
        }
    }
    None
}

fn read_attr_value<'a>(tag: &'a str, bytes: &[u8], i: &mut usize) -> &'a str {
    while bytes.get(*i).is_some_and(u8::is_ascii_whitespace) {
        *i += 1;
    }
    match bytes.get(*i).copied() {
        Some(q @ (b'"' | b'\'')) => {
            *i += 1;
            let start = *i;
            while bytes.get(*i).is_some_and(|&b| b != q) {
                *i += 1;
            }
            let slice = tag.get(start..*i).unwrap_or("");
            if bytes.get(*i) == Some(&q) {
                *i += 1;
            }
            slice
        }
        Some(_) => {
            let start = *i;
            while bytes
                .get(*i)
                .is_some_and(|b| !b.is_ascii_whitespace() && *b != b'/')
            {
                *i += 1;
            }
            tag.get(start..*i).unwrap_or("")
        }
        None => "",
    }
}

fn decode_html_entities(raw: &str) -> String {
    raw.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for ch in s.chars().take(max_chars) {
        out.push(ch);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_og_metadata_and_resolves_relative_icons() {
        let html = r#"
        <html><head>
            <title>Fallback Title</title>
            <meta property="og:title" content="DeepMind &amp; Context" />
            <meta property="og:description" content="Infinite canvas research notes." />
            <meta property="og:site_name" content="Example Docs" />
            <meta property="og:image" content="/og-card.png" />
            <link rel="icon" href="/favicon.png" />
            <link rel="apple-touch-icon" href="//cdn.example.com/apple.png" />
        </head><body></body></html>"#;
        let meta = parse_html_head_meta(html, "https://example.com/blog/post");
        assert_eq!(meta.title.as_deref(), Some("DeepMind & Context"));
        assert_eq!(
            meta.description.as_deref(),
            Some("Infinite canvas research notes.")
        );
        assert_eq!(meta.provider.as_deref(), Some("Example Docs"));
        assert_eq!(
            meta.image_url.as_deref(),
            Some("https://example.com/og-card.png")
        );
        assert_eq!(
            meta.icon_urls,
            vec![
                "https://example.com/favicon.png",
                "https://cdn.example.com/apple.png"
            ]
        );
    }

    #[test]
    fn extracts_embedded_png_from_ico_container() {
        let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4];
        let mut ico = vec![0, 0, 1, 0, 1, 0]; // ICONDIR (1 entry)
        ico.extend_from_slice(&[16, 16, 0, 0, 1, 0, 32, 0]);
        ico.extend_from_slice(&u32::try_from(png.len()).unwrap().to_le_bytes());
        ico.extend_from_slice(&22_u32.to_le_bytes());
        ico.extend_from_slice(&png);
        assert_eq!(extract_png_from_ico(&ico), Some(png.as_slice()));
    }
}
