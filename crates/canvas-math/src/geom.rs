use serde::{Deserialize, Serialize};

/// A finite `f64` invariant ("parse, don't validate"): `NaN` and infinities are rejected at construction.
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd, Default, Serialize, Deserialize)]
#[serde(try_from = "f64", into = "f64")]
pub struct FiniteF64(f64);

/// Error returned when a non-finite float (`NaN` or `±inf`) is rejected.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NonFiniteError;

impl core::fmt::Display for NonFiniteError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("expected a finite floating-point number")
    }
}

impl core::error::Error for NonFiniteError {}

impl FiniteF64 {
    pub const ZERO: Self = Self(0.0);
    pub const ONE: Self = Self(1.0);

    #[must_use]
    pub fn new(v: f64) -> Option<Self> {
        v.is_finite().then_some(Self(v))
    }

    #[must_use]
    pub const fn get(self) -> f64 {
        self.0
    }
}

impl TryFrom<f64> for FiniteF64 {
    type Error = NonFiniteError;

    fn try_from(value: f64) -> Result<Self, Self::Error> {
        Self::new(value).ok_or(NonFiniteError)
    }
}

impl From<FiniteF64> for f64 {
    fn from(value: FiniteF64) -> Self {
        value.0
    }
}

/// World-space 2D point/vector in `f64` precision (infinite canvas safe).
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Vec2 {
    pub x: f64,
    pub y: f64,
}

impl Vec2 {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0 };

    #[must_use]
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    #[must_use]
    pub fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }

    #[must_use]
    pub fn scale(self, factor: f64) -> Self {
        Self {
            x: self.x * factor,
            y: self.y * factor,
        }
    }

    #[must_use]
    pub fn length_sq(self) -> f64 {
        self.x * self.x + self.y * self.y
    }
}

impl core::ops::Add for Vec2 {
    type Output = Self;

    fn add(self, other: Self) -> Self::Output {
        Self {
            x: self.x + other.x,
            y: self.y + other.y,
        }
    }
}

impl core::ops::Sub for Vec2 {
    type Output = Self;

    fn sub(self, other: Self) -> Self::Output {
        Self {
            x: self.x - other.x,
            y: self.y - other.y,
        }
    }
}

/// Camera-relative `f32` vertex position suitable for zero-copy GPU upload.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Vec2f32 {
    pub x: f32,
    pub y: f32,
}

/// Axis-aligned bounding rectangle in world `f64` coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    #[must_use]
    pub const fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    #[must_use]
    pub fn is_valid(self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.width.is_finite()
            && self.height.is_finite()
            && self.width >= 0.0
            && self.height >= 0.0
    }

    #[must_use]
    pub fn contains_point(self, p: Vec2) -> bool {
        p.x >= self.x && p.x <= self.x + self.width && p.y >= self.y && p.y <= self.y + self.height
    }

    #[must_use]
    pub fn intersects(self, other: Self) -> bool {
        self.x <= other.x + other.width
            && self.x + self.width >= other.x
            && self.y <= other.y + other.height
            && self.y + self.height >= other.y
    }
}

/// Unrotated 2D infinite-canvas camera (ADR: camera never rotates).
/// `origin` is the world-space coordinate at viewport `(0, 0)`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Camera {
    pub origin: Vec2,
    pub zoom: f64,
}

impl Default for Camera {
    fn default() -> Self {
        Self {
            origin: Vec2::ZERO,
            zoom: 1.0,
        }
    }
}

impl Camera {
    pub const MIN_ZOOM: f64 = 0.02;
    pub const MAX_ZOOM: f64 = 32.0;

    #[must_use]
    pub fn clamped_zoom(zoom: f64) -> f64 {
        if zoom.is_finite() {
            zoom.clamp(Self::MIN_ZOOM, Self::MAX_ZOOM)
        } else {
            1.0
        }
    }

    /// Floating-origin subtraction in `f64` before narrowing to `f32` for GPU buffers.
    #[must_use]
    #[expect(
        clippy::cast_possible_truncation,
        reason = "camera-relative f64 to GPU f32"
    )]
    pub fn world_to_camera_f32(self, world: Vec2) -> Vec2f32 {
        let rel = world - self.origin;
        Vec2f32 {
            x: rel.x as f32,
            y: rel.y as f32,
        }
    }

    /// Convert screen (viewport CSS/point) coordinates into `f64` world coordinates.
    #[must_use]
    pub fn screen_to_world(self, screen: Vec2) -> Vec2 {
        let z = Self::clamped_zoom(self.zoom);
        Vec2::new(self.origin.x + screen.x / z, self.origin.y + screen.y / z)
    }

    /// Convert `f64` world coordinates into screen (viewport CSS/point) coordinates.
    #[must_use]
    pub fn world_to_screen(self, world: Vec2) -> Vec2 {
        let z = Self::clamped_zoom(self.zoom);
        let rel = world - self.origin;
        Vec2::new(rel.x * z, rel.y * z)
    }

    /// Zoom around an anchor point in screen coordinates without shifting the world point beneath it.
    #[must_use]
    pub fn zoom_around(self, screen_anchor: Vec2, factor: f64) -> Self {
        if !factor.is_finite() || factor <= 0.0 {
            return self;
        }
        let world_anchor = self.screen_to_world(screen_anchor);
        let next_zoom = Self::clamped_zoom(self.zoom * factor);
        let next_origin = Vec2::new(
            world_anchor.x - screen_anchor.x / next_zoom,
            world_anchor.y - screen_anchor.y / next_zoom,
        );
        Self {
            origin: next_origin,
            zoom: next_zoom,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn floating_origin_preserves_precision_far_from_zero() {
        let far = 1e9_f64;
        let cam = Camera {
            origin: Vec2::new(far, -far),
            zoom: 2.0,
        };
        let rel = cam.world_to_camera_f32(Vec2::new(far + 12.5, -far + 3.25));
        assert!((rel.x - 12.5).abs() < 1e-5);
        assert!((rel.y - 3.25).abs() < 1e-5);
    }

    #[test]
    fn zoom_around_keeps_anchor_world_point_fixed() {
        let cam = Camera {
            origin: Vec2::new(100.0, 50.0),
            zoom: 1.5,
        };
        let anchor = Vec2::new(320.0, 240.0);
        let before = cam.screen_to_world(anchor);
        let zoomed = cam.zoom_around(anchor, 2.0);
        let after = zoomed.screen_to_world(anchor);
        assert!((before.x - after.x).abs() < 1e-9);
        assert!((before.y - after.y).abs() < 1e-9);
    }

    #[test]
    fn finite_f64_rejects_nan_and_infinity() {
        assert!(FiniteF64::new(f64::NAN).is_none());
        assert!(FiniteF64::new(f64::INFINITY).is_none());
        assert_eq!(FiniteF64::new(42.0).map(FiniteF64::get), Some(42.0));
    }
}
