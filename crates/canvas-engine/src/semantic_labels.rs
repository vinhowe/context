//! Concise human-readable semantic labels for Media and Widget nodes.

use canvas_schema::MediaSource;
use std::hash::Hash;

pub(super) fn hash_media_kind<H: std::hash::Hasher>(
    source: &MediaSource,
    is_locked: bool,
    h: &mut H,
) {
    (6_u8, is_locked).hash(h);
    match source {
        MediaSource::Image { blob, mime } => (1_u8, &blob.0, mime).hash(h),
        MediaSource::PdfPage { blob, page_index } => (2_u8, &blob.0, page_index).hash(h),
    }
}

pub(super) fn describe_media_label(source: &MediaSource, is_locked: bool) -> String {
    let base = match source {
        MediaSource::Image { mime, .. } => {
            let subtype = mime
                .split_once('/')
                .map(|(_, sub)| sub.trim())
                .filter(|s| !s.is_empty());
            match subtype {
                Some(sub) => format!("Image ({})", sub.to_ascii_uppercase()),
                None => "Image".to_owned(),
            }
        }
        MediaSource::PdfPage { page_index, .. } => {
            format!("PDF page {}", page_index.saturating_add(1))
        }
    };
    if is_locked {
        format!("{base} (Locked)")
    } else {
        base
    }
}

pub(super) fn describe_widget_label(
    bundle_id: &str,
    state_json: &str,
    title: Option<&str>,
    summary: Option<&str>,
    error_message: Option<&str>,
) -> String {
    let base = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map_or_else(|| format!("Widget {bundle_id}"), str::to_owned);
    if let Some(err) = error_message.map(str::trim).filter(|s| !s.is_empty()) {
        return format!("{base} (Error: {err})");
    }
    if let Some(sum) = summary.map(str::trim).filter(|s| !s.is_empty()) {
        return format!("{base}: {sum}");
    }
    if let Some(preview) = concise_state_preview(state_json) {
        return format!("{base}: {preview}");
    }
    base
}

pub(crate) fn concise_state_preview(state_json: &str) -> Option<String> {
    let parsed: serde_json::Value = serde_json::from_str(state_json).ok()?;
    let preview = match parsed {
        serde_json::Value::Object(map) if !map.is_empty() => map
            .iter()
            .take(3)
            .map(|(k, v)| match v {
                serde_json::Value::String(s) => format!("{k}={s}"),
                serde_json::Value::Number(n) => format!("{k}={n}"),
                serde_json::Value::Bool(b) => format!("{k}={b}"),
                _ => k.clone(),
            })
            .collect::<Vec<_>>()
            .join(", "),
        serde_json::Value::String(s) if !s.trim().is_empty() => s.trim().to_owned(),
        _ => return None,
    };
    let clipped: String = preview.chars().take(80).collect();
    if clipped.is_empty() {
        None
    } else {
        Some(clipped)
    }
}
