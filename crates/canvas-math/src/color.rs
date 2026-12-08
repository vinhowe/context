#![allow(unexpected_cfgs, reason = "Kani verifier sets cfg(kani)")]

use serde::{Deserialize, Serialize};

/// Canonical perceptual color in OKLCH space (`l` in `[0, 1]`, `c >= 0`, `h` in degrees, `a` in `[0, 1]`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Oklch {
    pub l: f32,
    pub c: f32,
    pub h: f32,
    pub a: f32,
}

/// Linear-light premultiplied-ready RGBA tuple for Metal/`WebGPU` shading.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LinearRgb {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

/// Fixed-point OKLCH lightness for perceptual light/dark canvas polarity inversion.
/// Preserves mid-tone vivid inks (Cobalt/Vermilion at `L = 0.62`) while mapping black (`0.0`) <-> white (`1.0`)
/// and near-black (`0.145`) <-> off-white (`0.940`) as a smooth C-infinity involution.
const DARK_ADAPT_FIXED_L: f32 = 0.62;
const DARK_ADAPT_K: f32 =
    (1.0 - 2.0 * DARK_ADAPT_FIXED_L) / (DARK_ADAPT_FIXED_L * DARK_ADAPT_FIXED_L);

/// Convert linear sRGB (`scRGB`) to linear Display P3 (CSS Color 4 D65 matrix).
#[must_use]
pub fn linear_srgb_to_linear_p3(rgb: LinearRgb) -> [f32; 3] {
    [
        0.822_461_97 * rgb.r + 0.177_538_03 * rgb.g,
        0.033_194_2 * rgb.r + 0.966_805_8 * rgb.g,
        0.017_082_63 * rgb.r + 0.072_397_44 * rgb.g + 0.910_519_93 * rgb.b,
    ]
}

/// Convert linear Display P3 back to extended linear sRGB (`scRGB`, exact inverse of `linear_srgb_to_linear_p3`).
#[must_use]
fn linear_p3_to_linear_srgb(p3: [f32; 3], a: f32) -> LinearRgb {
    let [rp, gp, bp] = p3;
    LinearRgb {
        r: 1.224_940_2 * rp - 0.224_940_18 * gp,
        g: -0.042_056_96 * rp + 1.042_057 * gp,
        b: -0.019_637_55 * rp - 0.078_636_05 * gp + 1.098_273_6 * bp,
        a,
    }
}

fn is_in_unit_cube(rgb: [f32; 3]) -> bool {
    let [r, g, b] = rgb;
    (0.0..=1.0).contains(&r) && (0.0..=1.0).contains(&g) && (0.0..=1.0).contains(&b)
}

impl Oklch {
    #[must_use]
    pub const fn new(l: f32, c: f32, h: f32, a: f32) -> Self {
        Self { l, c, h, a }
    }

    /// Adapt a canonical light-canvas OKLCH color for the active canvas polarity (`is_dark`).
    ///
    /// Uses the smooth Möbius involution `f(L) = (1 - L) / (1 + k * L)` with fixed point `0.62`:
    /// - `f(0.0) = 1.0` (black <-> white), `f(0.145) ≈ 0.940` (dark ink <-> crisp light ink)
    /// - `f(0.62) = 0.62` (mid-tone chromatic inks stay vibrant on both backgrounds)
    /// - Exact self-inverse (`adapt_for_theme(true).adapt_for_theme(true) == self`), so color
    ///   pickers in dark mode un-adapt picked screen colors back into canonical light-canvas OKLCH
    ///   using the exact same function.
    #[must_use]
    pub fn adapt_for_theme(self, is_dark: bool) -> Self {
        let l = if self.l.is_finite() {
            self.l.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let c = if self.c.is_finite() {
            self.c.clamp(0.0, 0.5)
        } else {
            0.0
        };
        let h = if self.h.is_finite() {
            self.h.rem_euclid(360.0)
        } else {
            0.0
        };
        let a = if self.a.is_finite() {
            self.a.clamp(0.0, 1.0)
        } else {
            1.0
        };
        if !is_dark {
            return Self::new(l, c, h, a);
        }
        let denom = 1.0 + DARK_ADAPT_K * l;
        let inverted_l = if denom.abs() > 1e-6 {
            ((1.0 - l) / denom).clamp(0.0, 1.0)
        } else {
            1.0 - l
        };
        Self::new(inverted_l, c, h, a)
    }

    /// Convert OKLCH into unclamped extended linear sRGB (`scRGB`), preserving wide-gamut
    /// Display P3 / Rec.2020 chromas (channels `< 0` or `> 1`) and HDR lightness (`l > 1`).
    /// Reference SDR white `(l = 1, c = 0)` maps to `(1.0, 1.0, 1.0)`.
    /// Clamps pathological lightness/chroma magnitudes so cubic `LMS` math never overflows to `Inf`/`NaN`.
    #[must_use]
    pub fn to_extended_linear_srgb(self) -> LinearRgb {
        const MAX_HDR_LIGHTNESS: f32 = 100.0;
        const MAX_CHROMA: f32 = 10.0;
        let l_clean = if self.l.is_finite() {
            self.l.clamp(0.0, MAX_HDR_LIGHTNESS)
        } else {
            0.0
        };
        let c_clean = if self.c.is_finite() {
            self.c.clamp(0.0, MAX_CHROMA)
        } else {
            0.0
        };
        let h_rad = if self.h.is_finite() {
            self.h.rem_euclid(360.0).to_radians()
        } else {
            0.0
        };
        let (sin_h, cos_h) = h_rad.sin_cos();
        let a_ok = c_clean
            * if cos_h.is_finite() {
                cos_h.clamp(-1.0, 1.0)
            } else {
                0.0
            };
        let b_ok = c_clean
            * if sin_h.is_finite() {
                sin_h.clamp(-1.0, 1.0)
            } else {
                0.0
            };

        let l_ = l_clean + 0.396_337_78 * a_ok + 0.215_803_76 * b_ok;
        let m_ = l_clean - 0.105_561_35 * a_ok - 0.063_854_17 * b_ok;
        let s_ = l_clean - 0.089_484_18 * a_ok - 1.291_485_5 * b_ok;

        let l_cubed = l_ * l_ * l_;
        let m_cubed = m_ * m_ * m_;
        let s_cubed = s_ * s_ * s_;

        let r = 4.076_741_7 * l_cubed - 3.307_711_6 * m_cubed + 0.230_969_94 * s_cubed;
        let g = -1.268_438 * l_cubed + 2.609_757_4 * m_cubed - 0.341_319_38 * s_cubed;
        let b = -0.004_196_086_3 * l_cubed - 0.703_418_6 * m_cubed + 1.707_614_7 * s_cubed;
        let a = if self.a.is_finite() {
            self.a.clamp(0.0, 1.0)
        } else {
            1.0
        };

        LinearRgb { r, g, b, a }
    }

    /// Convert OKLCH into extended linear sRGB (`scRGB`) gamut-mapped strictly inside SDR Display P3 (`[0, 1]^3`).
    ///
    /// Preserves perceptual OKLCH lightness `L` and hue `H` by binary-searching chroma `C` onto the
    /// Display P3 boundary whenever out-of-gamut. Guarantees non-HDR vector geometry (inks, cards,
    /// text, connectors) retains full Display P3 saturation without ever emitting HDR luminance `> 1.0`
    /// on EDR/HDR surfaces.
    #[must_use]
    pub fn to_linear_srgb_in_display_p3(self) -> LinearRgb {
        if !(self.l.is_finite() && self.c.is_finite() && self.h.is_finite() && self.a.is_finite()) {
            return LinearRgb {
                r: 0.0,
                g: 0.0,
                b: 0.0,
                a: 1.0,
            };
        }
        let lum = self.l.clamp(0.0, 1.0);
        let chroma = self.c.clamp(0.0, 0.5);
        let hue = self.h.rem_euclid(360.0);
        let alpha = self.a.clamp(0.0, 1.0);
        if chroma <= 1e-6 || lum <= 1e-6 || lum >= 1.0 - 1e-6 {
            let gray = (lum * lum * lum).clamp(0.0, 1.0);
            return LinearRgb {
                r: gray,
                g: gray,
                b: gray,
                a: alpha,
            };
        }
        let ext = Self::new(lum, chroma, hue, alpha).to_extended_linear_srgb();
        if is_in_unit_cube(linear_srgb_to_linear_p3(ext)) {
            return ext;
        }
        let mut lo = 0.0_f32;
        let mut hi = chroma;
        for _ in 0..12 {
            let mid = 0.5 * (lo + hi);
            let probe = Self::new(lum, mid, hue, alpha).to_extended_linear_srgb();
            if is_in_unit_cube(linear_srgb_to_linear_p3(probe)) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let mapped = Self::new(lum, lo, hue, alpha).to_extended_linear_srgb();
        let [rp, gp, bp] = linear_srgb_to_linear_p3(mapped);
        linear_p3_to_linear_srgb(
            [rp.clamp(0.0, 1.0), gp.clamp(0.0, 1.0), bp.clamp(0.0, 1.0)],
            alpha,
        )
    }

    /// Convert OKLCH into SDR-clamped linear sRGB (`[0, 1]` per channel).
    #[must_use]
    pub fn to_linear_srgb(self) -> LinearRgb {
        let ext = Self::new(
            if self.l.is_finite() {
                self.l.clamp(0.0, 1.0)
            } else {
                0.0
            },
            self.c,
            self.h,
            self.a,
        )
        .to_extended_linear_srgb();
        LinearRgb {
            r: ext.r.clamp(0.0, 1.0),
            g: ext.g.clamp(0.0, 1.0),
            b: ext.b.clamp(0.0, 1.0),
            a: ext.a,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn achromatic_black_and_white_map_cleanly() {
        let black = Oklch::new(0.0, 0.0, 0.0, 1.0).to_linear_srgb();
        assert!(black.r.abs() < 1e-5 && black.g.abs() < 1e-5 && black.b.abs() < 1e-5);

        let white = Oklch::new(1.0, 0.0, 0.0, 1.0).to_linear_srgb();
        assert!((white.r - 1.0).abs() < 1e-4);
        assert!((white.g - 1.0).abs() < 1e-4);
        assert!((white.b - 1.0).abs() < 1e-4);
    }

    #[test]
    fn extended_linear_srgb_preserves_display_p3_wide_gamut_and_hdr_headroom() {
        // Pure Display P3 green (~OKLCH L=0.85, C=0.31, H=145) exceeds sRGB gamut (negative R in scRGB).
        let p3_green = Oklch::new(0.85, 0.31, 145.0, 1.0);
        let ext = p3_green.to_extended_linear_srgb();
        let sdr = p3_green.to_linear_srgb();
        assert!(
            ext.r < 0.0,
            "expected negative R in scRGB for P3 green, got {ext:?}"
        );
        assert!(
            ext.g > 0.9,
            "expected high linear G for P3 green, got {ext:?}"
        );
        assert!(
            sdr.r >= 0.0 && sdr.r < 1e-6,
            "to_linear_srgb must clamp negative channels to 0, got {sdr:?}"
        );

        // HDR emissive white (L > 1.0) maps above 1.0 SDR reference white.
        let hdr_white = Oklch::new(1.25, 0.0, 0.0, 1.0).to_extended_linear_srgb();
        assert!(hdr_white.r > 1.5 && hdr_white.g > 1.5 && hdr_white.b > 1.5);
    }

    #[test]
    fn display_p3_gamut_map_blocks_hdr_overshoot_while_preserving_p3_wide_gamut() {
        // Out-of-P3 bright yellow (would overshoot R > 1.1 in P3 if unclamped) clamps strictly <= 1.0 in P3.
        for &(l, c, h) in &[
            (0.92, 0.28, 95.0),
            (0.65, 0.38, 29.0),
            (0.85, 0.35, 195.0),
            (1.40, 0.50, 60.0),
            (0.20, 0.45, 260.0),
        ] {
            let lin = Oklch::new(l, c, h, 1.0).to_linear_srgb_in_display_p3();
            let [rp, gp, bp] = linear_srgb_to_linear_p3(lin);
            assert!(
                (-1e-4..=1.0 + 1e-4).contains(&rp)
                    && (-1e-4..=1.0 + 1e-4).contains(&gp)
                    && (-1e-4..=1.0 + 1e-4).contains(&bp),
                "expected Display P3 [0,1] for ({l},{c},{h}), got P3=({rp},{gp},{bp})"
            );
        }

        // Valid Display P3 emerald (slightly negative sRGB R, cleanly inside P3) keeps its wide-gamut scRGB value.
        let emerald = Oklch::new(0.64, 0.17, 155.0, 1.0);
        let mapped = emerald.to_linear_srgb_in_display_p3();
        assert!(
            mapped.r < 0.0,
            "wide-gamut P3 emerald should keep negative scRGB R, got {mapped:?}"
        );
        let [rp, gp, bp] = linear_srgb_to_linear_p3(mapped);
        assert!(rp >= 0.0 && gp <= 1.0 && bp >= 0.0);
    }

    #[test]
    fn theme_adaptation_is_exact_involution_inverting_black_and_white() {
        let black = Oklch::new(0.0, 0.0, 0.0, 1.0);
        let white = Oklch::new(1.0, 0.0, 0.0, 1.0);
        assert!((black.adapt_for_theme(true).l - 1.0).abs() < 1e-5);
        assert!(white.adapt_for_theme(true).l.abs() < 1e-5);
        assert!((Oklch::new(0.62, 0.19, 255.0, 1.0).adapt_for_theme(true).l - 0.62).abs() < 1e-5);

        for step in 0_u8..=20 {
            let l = f32::from(step) * 0.05;
            let orig = Oklch::new(l, 0.15, 210.0, 0.8);
            let round_trip = orig.adapt_for_theme(true).adapt_for_theme(true);
            assert!(
                (round_trip.l - orig.l).abs() < 1e-5,
                "expected involution for L={l}, got {}",
                round_trip.l
            );
            assert!((round_trip.c - orig.c).abs() < 1e-6);
            assert!((round_trip.h - orig.h).abs() < 1e-5);
            assert!((round_trip.a - orig.a).abs() < 1e-6);
        }
    }
}

#[cfg(kani)]
mod kani_proofs {
    use super::*;

    #[kani::proof]
    fn proof_oklch_to_linear_srgb_always_finite_and_unit_clamped() {
        let color = Oklch::new(kani::any(), kani::any(), kani::any(), kani::any());
        let sdr = color.to_linear_srgb();
        assert!(sdr.r.is_finite() && (0.0..=1.0).contains(&sdr.r));
        assert!(sdr.g.is_finite() && (0.0..=1.0).contains(&sdr.g));
        assert!(sdr.b.is_finite() && (0.0..=1.0).contains(&sdr.b));
        assert!(sdr.a.is_finite() && (0.0..=1.0).contains(&sdr.a));
    }

    #[kani::proof]
    fn proof_oklch_to_extended_linear_srgb_always_finite() {
        let color = Oklch::new(kani::any(), kani::any(), kani::any(), kani::any());
        let ext = color.to_extended_linear_srgb();
        assert!(ext.r.is_finite());
        assert!(ext.g.is_finite());
        assert!(ext.b.is_finite());
        assert!(ext.a.is_finite() && (0.0..=1.0).contains(&ext.a));
    }
}
