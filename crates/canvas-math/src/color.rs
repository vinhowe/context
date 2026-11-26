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

    /// Convert OKLCH into linear sRGB with gamut clamping in linear light.
    #[must_use]
    pub fn to_linear_srgb(self) -> LinearRgb {
        let l_clamped = self.l.clamp(0.0, 1.0);
        let c_clamped = self.c.max(0.0);
        let h_rad = self.h.to_radians();
        let a_ok = c_clamped * h_rad.cos();
        let b_ok = c_clamped * h_rad.sin();

        let l_ = l_clamped + 0.396_337_78 * a_ok + 0.215_803_76 * b_ok;
        let m_ = l_clamped - 0.105_561_35 * a_ok - 0.063_854_17 * b_ok;
        let s_ = l_clamped - 0.089_484_18 * a_ok - 1.291_485_5 * b_ok;

        let l_cubed = l_ * l_ * l_;
        let m_cubed = m_ * m_ * m_;
        let s_cubed = s_ * s_ * s_;

        let r = 4.076_741_7 * l_cubed - 3.307_711_6 * m_cubed + 0.230_969_94 * s_cubed;
        let g = -1.268_438 * l_cubed + 2.609_757_4 * m_cubed - 0.341_319_38 * s_cubed;
        let b = -0.004_196_086_3 * l_cubed - 0.703_418_6 * m_cubed + 1.707_614_7 * s_cubed;

        LinearRgb {
            r: r.clamp(0.0, 1.0),
            g: g.clamp(0.0, 1.0),
            b: b.clamp(0.0, 1.0),
            a: self.a.clamp(0.0, 1.0),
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
}
