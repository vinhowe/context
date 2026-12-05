//! Magic-byte media MIME detection shared across schema validation and server blob ingestion.

fn is_avif_ftyp(header: &[u8]) -> bool {
    let Some((&[b0, b1, b2, b3, b'f', b't', b'y', b'p', m0, m1, m2, m3], _)) =
        header.split_first_chunk::<12>()
    else {
        return false;
    };
    let box_size = u32::from_be_bytes([b0, b1, b2, b3]) as usize;
    if box_size < 12 {
        return false;
    }
    let major = [m0, m1, m2, m3];
    if &major == b"avif" || &major == b"avis" {
        return true;
    }
    let end = box_size.min(header.len());
    header.get(16..end).is_some_and(|compat| {
        compat
            .chunks_exact(4)
            .any(|brand| brand == b"avif" || brand == b"avis")
    })
}

/// Detect supported media MIME type strictly from leading magic bytes.
#[must_use]
pub fn detect_media_mime(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, ..] => Some("image/png"),
        [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some("image/webp"),
        [b'%', b'P', b'D', b'F', b'-', ..] => Some("application/pdf"),
        _ if is_avif_ftyp(bytes) => Some("image/avif"),
        _ => None,
    }
}
