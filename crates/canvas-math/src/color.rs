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

impl Oklch {
    #[must_use]
    pub const fn new(l: f32, c: f32, h: f32, a: f32) -> Self {
        Self { l, c, h, a }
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
