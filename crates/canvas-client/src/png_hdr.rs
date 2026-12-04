//! ST 2084 PQ luminance encoding and PNG `cICP` HDR chunk splicing shared by Web & iPad.

/// Encode a linear SDR luminance multiplier (`1.0 = 203 nits`) as an 8-bit ST 2084 PQ code value.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "clamped [0, 255] rounded f64 fits u8"
)]
#[must_use]
pub fn pq_byte_from_sdr_mult(sdr_mult: f64) -> u8 {
    if sdr_mult.is_nan() {
        return 0;
    }
    if sdr_mult.is_infinite() {
        return if sdr_mult.is_sign_positive() { 255 } else { 0 };
    }
    let l = ((sdr_mult * 203.0) / 10_000.0).clamp(0.0, 1.0);
    let lm1 = l.powf(0.159_301_757_812_5);
    let v = ((0.835_937_5 + 18.851_562_5 * lm1) / (1.0 + 18.687_5 * lm1)).powf(78.843_75);
    (v.clamp(0.0, 1.0) * 255.0).round() as u8
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut c = 0xFFFF_FFFF_u32;
    for &byte in bytes {
        c ^= u32::from(byte);
        for _ in 0..8 {
            c = if (c & 1) != 0 {
                0xEDB8_8320 ^ (c >> 1)
            } else {
                c >> 1
            };
        }
    }
    c ^ 0xFFFF_FFFF
}

/// Splice a valid 16-byte PNG `cICP` chunk immediately after `IHDR` (default: Display P3 `12` + ST 2084 PQ `16`).
#[must_use]
pub fn inject_png_cicp_chunk(png_bytes: &[u8], primaries: u8, transfer: u8) -> Vec<u8> {
    const PNG_SIG: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    if png_bytes.len() < 33 || png_bytes.get(..8) != Some(&PNG_SIG) {
        return png_bytes.to_vec();
    }
    let Some(len_bytes) = png_bytes.get(8..12) else {
        return png_bytes.to_vec();
    };
    let ihdr_len = u32::from_be_bytes([
        len_bytes.first().copied().unwrap_or(0),
        len_bytes.get(1).copied().unwrap_or(0),
        len_bytes.get(2).copied().unwrap_or(0),
        len_bytes.get(3).copied().unwrap_or(0),
    ]) as usize;
    let insert_at = 8_usize.saturating_add(12).saturating_add(ihdr_len);
    let (Some(head), Some(tail)) = (png_bytes.get(..insert_at), png_bytes.get(insert_at..)) else {
        return png_bytes.to_vec();
    };
    let type_and_data = [0x63_u8, 0x49, 0x43, 0x50, primaries, transfer, 0, 1];
    let crc = crc32(&type_and_data).to_be_bytes();
    let mut out = Vec::with_capacity(png_bytes.len() + 16);
    out.extend_from_slice(head);
    out.extend_from_slice(&[0, 0, 0, 4]);
    out.extend_from_slice(&type_and_data);
    out.extend_from_slice(&crc);
    out.extend_from_slice(tail);
    out
}
