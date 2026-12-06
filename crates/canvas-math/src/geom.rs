#![allow(unexpected_cfgs, reason = "Kani verifier sets cfg(kani)")]

use serde::{Deserialize, Serialize};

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
        if !self.is_valid() || !other.is_valid() {
            return false;
        }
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
        let cur_zoom = Self::clamped_zoom(self.zoom);
        let fallback = Self {
            origin: self.origin,
            zoom: cur_zoom,
        };
        if !self.origin.is_finite()
            || !screen_anchor.is_finite()
            || !factor.is_finite()
            || factor <= 0.0
        {
            return fallback;
        }
        let world_anchor = self.screen_to_world(screen_anchor);
        if !world_anchor.is_finite() {
            return fallback;
        }
        let raw_zoom = cur_zoom * factor;
        let next_zoom = if raw_zoom.is_infinite() {
            Self::MAX_ZOOM
        } else {
            Self::clamped_zoom(raw_zoom)
        };
        let next_origin = Vec2::new(
            world_anchor.x - screen_anchor.x / next_zoom,
            world_anchor.y - screen_anchor.y / next_zoom,
        );
        if !next_origin.is_finite() {
            return fallback;
        }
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
}

#[cfg(kani)]
mod kani_proofs {
    use super::*;

    #[kani::proof]
    fn proof_clamped_zoom_always_finite_and_bounded() {
        let z: f64 = kani::any();
        let clamped = Camera::clamped_zoom(z);
        assert!(clamped.is_finite());
        assert!(clamped >= Camera::MIN_ZOOM && clamped <= Camera::MAX_ZOOM);
    }

    #[kani::proof]
    fn proof_camera_panic_free_and_nan_free_on_finite_coords_and_arbitrary_zoom() {
        let ox: f64 = kani::any();
        let oy: f64 = kani::any();
        let px: f64 = kani::any();
        let py: f64 = kani::any();
        kani::assume(ox.is_finite() && oy.is_finite() && px.is_finite() && py.is_finite());
        let cam = Camera {
            origin: Vec2::new(ox, oy),
            zoom: kani::any(),
        };
        let pt = Vec2::new(px, py);
        let factor: f64 = kani::any();
        let _ = cam.world_to_camera_f32(pt);
        let _ = cam.screen_to_world(pt);
        let _ = cam.world_to_screen(pt);
        let next = cam.zoom_around(pt, factor);
        assert!(next.origin.is_finite());
        assert!(next.zoom.is_finite());
    }

    #[inline(always)]
    fn assert_roundtrip_at_zoom(ox: i8, sx: i8, zoom: f64) {
        let cam = Camera {
            origin: Vec2::new(f64::from(ox), 0.0),
            zoom,
        };
        let screen = Vec2::new(f64::from(sx), 0.0);
        let world = cam.screen_to_world(screen);
        assert!(world.is_finite());
        let back_screen = cam.world_to_screen(world);
        assert!(back_screen.is_finite());
        assert_eq!(back_screen.x, screen.x);
    }

    #[kani::proof]
    #[kani::solver(cadical)]
    fn proof_camera_screen_world_roundtrip_invertible() {
        let ox: i8 = kani::any();
        let sx: i8 = kani::any();
        let branch: u8 = kani::any();
        match branch % 4 {
            0 => assert_roundtrip_at_zoom(ox, sx, 0.25),
            1 => assert_roundtrip_at_zoom(ox, sx, 1.0),
            2 => assert_roundtrip_at_zoom(ox, sx, 4.0),
            _ => assert_roundtrip_at_zoom(ox, sx, Camera::MAX_ZOOM),
        }
    }

    #[kani::proof]
    fn proof_zoom_around_preserves_finite_camera_and_monotonic_zoom() {
        let ox: f64 = kani::any();
        let zoom: f64 = kani::any();
        kani::assume(ox.is_finite());
        kani::assume(zoom >= Camera::MIN_ZOOM && zoom <= Camera::MAX_ZOOM);

        let cam = Camera {
            origin: Vec2::new(ox, 0.0),
            zoom,
        };
        let anchor = Vec2::new(kani::any(), 0.0);
        let factor: f64 = kani::any();
        let next = cam.zoom_around(anchor, factor);

        assert!(next.origin.is_finite());
        assert!(next.zoom.is_finite());
        assert!(next.zoom >= Camera::MIN_ZOOM && next.zoom <= Camera::MAX_ZOOM);
        if anchor.is_finite() && factor.is_finite() && factor > 1.0 {
            assert!(next.zoom >= cam.zoom);
        }
    }

    #[kani::proof]
    fn proof_rect_intersects_symmetry_and_reflexivity() {
        let ax: f32 = kani::any();
        let aw: f32 = kani::any();
        let bx: f32 = kani::any();
        let bw: f32 = kani::any();
        let a = Rect::new(f64::from(ax), 0.0, f64::from(aw), 10.0);
        let b = Rect::new(f64::from(bx), 0.0, f64::from(bw), 10.0);
        let ab = a.intersects(b);
        let ba = b.intersects(a);
        if a.is_valid() && b.is_valid() {
            assert_eq!(ab, ba);
            assert!(a.intersects(a));
        }
    }

    #[kani::proof]
    fn proof_rect_shared_point_implies_intersects() {
        let ax: i32 = kani::any();
        let aw: u16 = kani::any();
        let bx: i32 = kani::any();
        let bw: u16 = kani::any();
        let px: i32 = kani::any();
        kani::assume((-100_000..=100_000).contains(&ax));
        kani::assume((-100_000..=100_000).contains(&bx));
        kani::assume((-200_000..=200_000).contains(&px));
        let a = Rect::new(f64::from(ax), 0.0, f64::from(aw), 10.0);
        let b = Rect::new(f64::from(bx), 0.0, f64::from(bw), 10.0);
        let p = Vec2::new(f64::from(px), 5.0);
        if a.contains_point(p) && b.contains_point(p) {
            assert!(a.intersects(b));
        }
    }
}
