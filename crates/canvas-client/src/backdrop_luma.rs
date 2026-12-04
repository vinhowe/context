//! Shared perceptual backdrop lightness math, 32x32 luma grid extraction/sampling,
//! and Obsidian/Porcelain adaptive hysteresis policy used by Web and iPad chrome probes.

/// Side length (pixels) of downsampled per-image perceptual lightness grids.
pub const LUMA_GRID_SIZE: usize = 32;
/// Upper hysteresis threshold above which adaptive floating chrome switches to Obsidian (dark ink).
pub const BACKDROP_HYSTERESIS_HIGH: f64 = 0.56;
/// Lower hysteresis threshold below which adaptive floating chrome switches to Porcelain (white ink).
pub const BACKDROP_HYSTERESIS_LOW: f64 = 0.44;

/// Decide Obsidian (dark ink) vs Porcelain (bright white) using hysteresis so mid-gray never chatters.
/// Non-finite `luminance` (e.g. `NaN`) falls back to `fallback_light_theme`.
#[must_use]
pub const fn resolve_adaptive_obsidian(
    luminance: f64,
    current_obsidian: bool,
    fallback_light_theme: bool,
) -> bool {
    if !luminance.is_finite() {
        return fallback_light_theme;
    }
    if luminance > BACKDROP_HYSTERESIS_HIGH {
        return true;
    }
    if luminance < BACKDROP_HYSTERESIS_LOW {
        return false;
    }
    current_obsidian
}

fn srgb_byte_to_linear(v: u8) -> f64 {
    let s = f64::from(v) / 255.0;
    if s <= 0.04045 {
        s / 12.92
    } else {
        ((s + 0.055) / 1.055).powf(2.4)
    }
}

/// Convert linear sRGB into approximate `OKLab` perceptual lightness `L` in `[0, 1]`.
#[must_use]
pub fn linear_rgb_to_perceptual_l(r: f64, g: f64, b: f64) -> f64 {
    if !(r.is_finite() && g.is_finite() && b.is_finite()) {
        return 0.0;
    }
    let y = (0.2126 * r + 0.7152 * g + 0.0722 * b).max(0.0);
    y.cbrt().min(1.0)
}

/// Convert a 32x32 RGBA8 pixel buffer (4096 bytes) into a 1024-byte perceptual lightness grid.
/// Set `premultiplied = true` for CoreGraphics premultiplied-alpha buffers (iPad) and `false` for `Canvas2D` `ImageData` (Web).
#[must_use]
pub fn rgba_to_luma_grid_32(rgba: &[u8], premultiplied: bool) -> Vec<u8> {
    let cell_count = LUMA_GRID_SIZE * LUMA_GRID_SIZE;
    let mut grid = vec![0u8; cell_count];
    for (cell, px) in grid.iter_mut().zip(rgba.chunks_exact(4)) {
        if let [r_raw, g_raw, b_raw, a_raw] = *px {
            let a = f64::from(a_raw) / 255.0;
            if premultiplied && a <= 0.001 {
                *cell = 0;
                continue;
            }
            let (r_byte, g_byte, b_byte) = if premultiplied {
                #[expect(
                    clippy::cast_possible_truncation,
                    clippy::cast_sign_loss,
                    reason = "clamped to [0, 255] before cast to u8"
                )]
                (
                    (f64::from(r_raw) / a).clamp(0.0, 255.0) as u8,
                    (f64::from(g_raw) / a).clamp(0.0, 255.0) as u8,
                    (f64::from(b_raw) / a).clamp(0.0, 255.0) as u8,
                )
            } else {
                (r_raw, g_raw, b_raw)
            };
            let l = linear_rgb_to_perceptual_l(
                srgb_byte_to_linear(r_byte),
                srgb_byte_to_linear(g_byte),
                srgb_byte_to_linear(b_byte),
            );
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "clamped to [0, 255] before cast to u8"
            )]
            {
                *cell = (l * a * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    grid
}

/// Bilinear lookup into a 32x32 perceptual lightness grid at normalized UV coordinates `[0, 1]`.
#[must_use]
pub fn sample_luma_grid_32(grid: &[u8], u: f64, v: f64) -> f64 {
    if grid.len() < LUMA_GRID_SIZE * LUMA_GRID_SIZE {
        return 0.0;
    }
    let max_idx_usize = LUMA_GRID_SIZE - 1;
    let max_idx = f64::from(u32::try_from(max_idx_usize).unwrap_or(31));
    let u_clamped = if u.is_finite() {
        u.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let v_clamped = if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let gx = u_clamped * max_idx;
    let gy = v_clamped * max_idx;
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "gx and gy are clamped to [0, 31]"
    )]
    let x0 = gx.floor() as usize;
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "gx and gy are clamped to [0, 31]"
    )]
    let y0 = gy.floor() as usize;
    let x1 = (x0 + 1).min(max_idx_usize);
    let y1 = (y0 + 1).min(max_idx_usize);
    let tx = gx - f64::from(u32::try_from(x0).unwrap_or(0));
    let ty = gy - f64::from(u32::try_from(y0).unwrap_or(0));
    let row0 = y0 * LUMA_GRID_SIZE;
    let row1 = y1 * LUMA_GRID_SIZE;
    let g00 = f64::from(grid.get(row0 + x0).copied().unwrap_or(0));
    let g10 = f64::from(grid.get(row0 + x1).copied().unwrap_or(0));
    let g01 = f64::from(grid.get(row1 + x0).copied().unwrap_or(0));
    let g11 = f64::from(grid.get(row1 + x1).copied().unwrap_or(0));
    let top = g00 * (1.0 - tx) + g10 * tx;
    let bot = g01 * (1.0 - tx) + g11 * tx;
    (top * (1.0 - ty) + bot * ty) / 255.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hysteresis_prevents_mid_gray_chatter() {
        assert!(resolve_adaptive_obsidian(0.85, false, false));
        assert!(resolve_adaptive_obsidian(0.5, true, false));
        assert!(!resolve_adaptive_obsidian(0.5, false, false));
        assert!(!resolve_adaptive_obsidian(0.2, true, false));
        assert!(!resolve_adaptive_obsidian(f64::NAN, true, false));
        assert!(resolve_adaptive_obsidian(f64::NAN, false, true));
    }

    #[test]
    fn converts_and_samples_32x32_luma_grid() {
        let mut rgba = vec![0u8; LUMA_GRID_SIZE * LUMA_GRID_SIZE * 4];
        for y in 0..LUMA_GRID_SIZE {
            for x in 0..LUMA_GRID_SIZE {
                let off = (y * LUMA_GRID_SIZE + x) * 4;
                let v = if x < LUMA_GRID_SIZE / 2 { 255 } else { 0 };
                rgba[off] = v;
                rgba[off + 1] = v;
                rgba[off + 2] = v;
                rgba[off + 3] = 255;
            }
        }
        let grid = rgba_to_luma_grid_32(&rgba, false);
        assert_eq!(grid.len(), 1024);
        assert!(sample_luma_grid_32(&grid, 0.1, 0.5) > 0.98);
        assert!(sample_luma_grid_32(&grid, 0.9, 0.5) < 0.02);
    }
}
