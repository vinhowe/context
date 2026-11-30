//! Minimal, panic-free, dependency-free RGBA8 PNG encoder (RFC 1950 + RFC 1951 fixed Huffman RLE).

const PNG_SIG: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];
const ADLER_MOD: u32 = 65_521;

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
    for row in 0..height {
        let start = row.saturating_mul(stride);
        let Some(slice) = rgba.get(start..start.saturating_add(stride)) else {
            break;
        };
        raw.push(1); // PNG Sub filter (bpp = 4): flat runs become zeros!
        for (i, &byte) in slice.iter().enumerate() {
            let left = i
                .checked_sub(4)
                .and_then(|j| slice.get(j).copied())
                .unwrap_or(0);
            raw.push(byte.wrapping_sub(left));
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
        crc ^= u32::from(b);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

fn adler32(data: &[u8]) -> u32 {
    let mut s1 = 1_u32;
    let mut s2 = 0_u32;
    for &b in data {
        s1 = (s1 + u32::from(b)) % ADLER_MOD;
        s2 = (s2 + s1) % ADLER_MOD;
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
        bw.write_fixed_lit(u16::from(byte));
        i = i.saturating_add(1);

        // Emit distance-1 back-references for repeated runs (especially Sub-filter zeros!).
        let mut run = 0_usize;
        while run < 258 && data.get(i.saturating_add(run)).copied() == Some(byte) {
            run = run.saturating_add(1);
        }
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
    acc: u32,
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

    fn write_bits(&mut self, value: u32, count: u8) {
        self.acc |= value << self.bits;
        self.bits = self.bits.saturating_add(count);
        while self.bits >= 8 {
            self.bytes.push((self.acc & 0xff) as u8);
            self.acc >>= 8;
            self.bits = self.bits.saturating_sub(8);
        }
    }

    fn write_huff_msb(&mut self, code: u32, len: u8) {
        let mut rev = 0_u32;
        for shift in 0..len {
            if (code & (1 << (len - 1 - shift))) != 0 {
                rev |= 1 << shift;
            }
        }
        self.write_bits(rev, len);
    }

    fn write_fixed_lit(&mut self, sym: u16) {
        if sym <= 143 {
            self.write_huff_msb(u32::from(sym) + 0x30, 8);
        } else if sym <= 255 {
            self.write_huff_msb(u32::from(sym - 144) + 0x190, 9);
        } else if sym <= 279 {
            self.write_huff_msb(u32::from(sym - 256), 7);
        } else {
            self.write_huff_msb(u32::from(sym - 280) + 0xc0, 8);
        }
    }

    fn write_fixed_length_dist1(&mut self, length: usize) {
        let (sym, extra_bits, extra_val) = deflate_length_code(length);
        self.write_fixed_lit(sym);
        if extra_bits > 0 {
            self.write_bits(extra_val, extra_bits);
        }
        // Distance code 0 (distance = 1) is 5 zero bits in fixed Huffman.
        self.write_bits(0, 5);
    }

    fn flush_byte(&mut self) {
        if self.bits > 0 {
            self.bytes.push((self.acc & 0xff) as u8);
            self.acc = 0;
            self.bits = 0;
        }
    }
}

const LEN_TABLE: [(u16, usize, u8); 29] = [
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

fn deflate_length_code(length: usize) -> (u16, u8, u32) {
    let clamped = length.clamp(3, 258);
    let mut best = (257_u16, 0_u8, 0_u32);
    for &(sym, base, extra) in &LEN_TABLE {
        let max_len = base + ((1_usize << extra) - 1);
        if clamped >= base && clamped <= max_len {
            let delta = u32::try_from(clamped.saturating_sub(base)).unwrap_or(0);
            best = (sym, extra, delta);
            break;
        }
    }
    best
}
