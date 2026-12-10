//! Panic-free geometry, floating-origin camera transforms (`f64` -> `f32`),
//! and perceptual `oklch` color conversion.

mod color;
mod geom;

pub use color::{LinearRgb, Oklch, linear_srgb_to_linear_p3};
pub use geom::{Camera, Rect, Vec2, Vec2f32};
