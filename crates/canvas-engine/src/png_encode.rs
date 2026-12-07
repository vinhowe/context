//! Minimal, panic-free, dependency-free RGBA8 PNG encoder (RFC 1950 + RFC 1951 fixed Huffman RLE).

const PNG_SIG: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];
const ADLER_MOD: u32 = 65_521;
const ADLER_NMAX: usize = 5_552;

#[expect(
    clippy::cast_possible_truncation,
    clippy::indexing_slicing,
    reason = "compile-time const CRC32 lookup table initialization"
)]
const CRC32_TABLE: [u32; 256] = {
    let mut table = [0_u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            let mask = (c & 1).wrapping_neg();
            c = (c >> 1) ^ (0xedb8_8320 & mask);
            k += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
};

#[expect(clippy::cast_possible_truncation, reason = "Huffman code <= 9 bits")]
const fn reverse_bits(code: u32, len: u8) -> u16 {
    let mut rev = 0_u32;
    let mut shift = 0_u8;
    while shift < len {
        if (code & (1 << (len - 1 - shift))) != 0 {
            rev |= 1 << shift;
        }
        shift += 1;
    }
    rev as u16
}

/// Precomputed bit-reversed `(code, bit_len)` table for RFC 1951 fixed Huffman symbols `0..=287`.
#[expect(
    clippy::cast_possible_truncation,
    clippy::indexing_slicing,
    reason = "compile-time const fixed Huffman table initialization"
)]
const FIXED_LIT_CODES: [(u16, u8); 288] = {
    let mut tbl = [(0_u16, 0_u8); 288];
    let mut sym = 0_usize;
    while sym < 288 {
        let (code, len) = if sym <= 143 {
            ((sym as u32) + 0x30, 8_u8)
        } else if sym <= 255 {
            (((sym - 144) as u32) + 0x190, 9_u8)
        } else if sym <= 279 {
            ((sym - 256) as u32, 7_u8)
        } else {
            (((sym - 280) as u32) + 0xc0, 8_u8)
        };
        tbl[sym] = (reverse_bits(code, len), len);
        sym += 1;
    }
    tbl
};

/// Precomputed `(sym_idx, extra_bits, extra_val)` lookup table for match lengths `3..=258` (indexed by `len - 3`).
#[expect(
    clippy::cast_possible_truncation,
    clippy::indexing_slicing,
    reason = "compile-time const DEFLATE length table initialization"
)]
const LEN_LUT: [(u16, u8, u8); 256] = {
    const BASES: [(u16, usize, u8); 29] = [
        (257, 3, 0),
        (258, 4, 0),
        (259, 5, 0),
        (260, 6, 0),
        (261, 7, 0),
        (262, 8, 0),
        (263, 9, 0),
        (264, 10, 0),
        (265, 11, 1),
        (266, 13, 1),
        (267, 15, 1),
        (268, 17, 1),
        (269, 19, 2),
        (270, 23, 2),
        (271, 27, 2),
        (272, 31, 2),
        (273, 35, 3),
        (274, 43, 3),
        (275, 51, 3),
        (276, 59, 3),
        (277, 67, 4),
        (278, 83, 4),
        (279, 99, 4),
        (280, 115, 4),
        (281, 131, 5),
        (282, 163, 5),
        (283, 195, 5),
        (284, 227, 5),
        (285, 258, 0),
    ];
    let mut lut = [(257_u16, 0_u8, 0_u8); 256];
    let mut idx = 0_usize;
    while idx < 29 {
        let (sym, base, extra) = BASES[idx];
        let span = 1_usize << extra;
        let mut d = 0_usize;
        while d < span {
            let len = base + d;
            if len >= 3 && len <= 258 {
                lut[len - 3] = (sym, extra, d as u8);
            }
            d += 1;
        }
        idx += 1;
    }
    lut
};

/// Encode an `width x height` RGBA8 framebuffer into a standard compressed PNG byte stream.
#[must_use]
pub fn encode_rgba_png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if width == 0 || height == 0 || rgba.len() != expected {
        return Vec::new();
    }

    let raw = build_sub_filtered_scanlines(width as usize, height as usize, rgba);
    let zlib = zlib_compress_fixed_rle(&raw);

    let mut out = Vec::with_capacity(64 + zlib.len());
    out.extend_from_slice(&PNG_SIG);

    let [w0, w1, w2, w3] = width.to_be_bytes();
    let [h0, h1, h2, h3] = height.to_be_bytes();
    let ihdr = [w0, w1, w2, w3, h0, h1, h2, h3, 8, 6, 0, 0, 0];
    write_chunk(&mut out, *b"IHDR", &ihdr);
    write_chunk(&mut out, *b"IDAT", &zlib);
    write_chunk(&mut out, *b"IEND", &[]);
    out
}

fn build_sub_filtered_scanlines(width: usize, height: usize, rgba: &[u8]) -> Vec<u8> {
    let stride = width.saturating_mul(4);
    let mut raw = Vec::with_capacity(height.saturating_mul(stride.saturating_add(1)));
    for slice in rgba.chunks_exact(stride) {
        raw.push(1); // PNG Sub filter (bpp = 4): flat runs become zeros!
        if let Some(first4) = slice.get(..4) {
            raw.extend_from_slice(first4);
        }
        if let (Some(curr), Some(prev)) = (slice.get(4..), slice.get(..stride.saturating_sub(4))) {
            raw.extend(
                curr.iter()
                    .zip(prev.iter())
                    .map(|(&c, &p)| c.wrapping_sub(p)),
            );
        }
    }
    raw
}

fn write_chunk(out: &mut Vec<u8>, kind: [u8; 4], data: &[u8]) {
    let len = u32::try_from(data.len()).unwrap_or(u32::MAX);
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(&kind);
    out.extend_from_slice(data);
    let crc = crc32_chunk(kind, data);
    out.extend_from_slice(&crc.to_be_bytes());
}

fn crc32_chunk(kind: [u8; 4], data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffff_u32;
    for &b in kind.iter().chain(data.iter()) {
        let idx = ((crc ^ u32::from(b)) & 0xff) as usize;
        let entry = CRC32_TABLE.get(idx).copied().unwrap_or(0);
        crc = (crc >> 8) ^ entry;
    }
    !crc
}

fn adler32(data: &[u8]) -> u32 {
    let mut s1 = 1_u32;
    let mut s2 = 0_u32;
    for chunk in data.chunks(ADLER_NMAX) {
        for &b in chunk {
            s1 = s1.wrapping_add(u32::from(b));
            s2 = s2.wrapping_add(s1);
        }
        s1 %= ADLER_MOD;
        s2 %= ADLER_MOD;
    }
    (s2 << 16) | s1
}

/// RFC 1950 zlib stream containing a single RFC 1951 fixed-Huffman block with distance-1 RLE.
/// Shrinks Sub-filtered canvas RGBA PNGs by ~20-60x with zero dynamic tables or hash state.
fn zlib_compress_fixed_rle(data: &[u8]) -> Vec<u8> {
    let mut bw = BitWriter::with_capacity(data.len() / 8 + 32);
    // Zlib header: CMF=0x78 (deflate, 32K window), FLG=0x01 (check bits valid).
    bw.bytes.push(0x78);
    bw.bytes.push(0x01);

    // Deflate block header: BFINAL=1, BTYPE=01 (fixed Huffman).
    bw.write_bits(1, 1);
    bw.write_bits(1, 2);

    let mut i = 0_usize;
    let n = data.len();
    while i < n {
        let Some(&byte) = data.get(i) else {
            break;
        };
        bw.write_fixed_lit(usize::from(byte));
        i = i.saturating_add(1);

        // Emit distance-1 back-references for repeated runs (especially Sub-filter zeros!).
        let rest = data.get(i..n.min(i.saturating_add(258))).unwrap_or(&[]);
        let run = rest.iter().take_while(|&&b| b == byte).count();
        if run >= 3 {
            bw.write_fixed_length_dist1(run);
            i = i.saturating_add(run);
        }
    }

    // End-of-block symbol (256).
    bw.write_fixed_lit(256);
    bw.flush_byte();
    bw.bytes.extend_from_slice(&adler32(data).to_be_bytes());
    bw.bytes
}

struct BitWriter {
    bytes: Vec<u8>,
    acc: u64,
    bits: u8,
}

impl BitWriter {
    fn with_capacity(cap: usize) -> Self {
        Self {
            bytes: Vec::with_capacity(cap),
            acc: 0,
            bits: 0,
        }
    }

    #[inline]
    #[expect(clippy::cast_possible_truncation, reason = "flushing low 32 bits")]
    fn write_bits(&mut self, value: u64, count: u8) {
        self.acc |= value << self.bits;
        self.bits = self.bits.saturating_add(count);
        if self.bits >= 32 {
            self.bytes
                .extend_from_slice(&(self.acc as u32).to_le_bytes());
            self.acc >>= 32;
            self.bits = self.bits.saturating_sub(32);
        }
    }

    #[inline]
    fn write_fixed_lit(&mut self, sym: usize) {
        if let Some(&(code, len)) = FIXED_LIT_CODES.get(sym) {
            self.write_bits(u64::from(code), len);
        }
    }

    #[inline]
    fn write_fixed_length_dist1(&mut self, length: usize) {
        let idx = length.clamp(3, 258).saturating_sub(3);
        let (sym, extra_bits, extra_val) = LEN_LUT.get(idx).copied().unwrap_or((257, 0, 0));
        self.write_fixed_lit(usize::from(sym));
        // Combine extra length bits + 5 zero bits for distance code 0 (distance = 1) in one write.
        self.write_bits(u64::from(extra_val), extra_bits.saturating_add(5));
    }

    fn flush_byte(&mut self) {
        while self.bits >= 8 {
            self.bytes.push((self.acc & 0xff) as u8);
            self.acc >>= 8;
            self.bits = self.bits.saturating_sub(8);
        }
        if self.bits > 0 {
            self.bytes.push((self.acc & 0xff) as u8);
            self.acc = 0;
            self.bits = 0;
        }
    }
}
