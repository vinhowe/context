//! Panic-free geometry, floating-origin camera transforms (`f64` -> `f32`),
//! and perceptual `oklch` color conversion.

mod color;
mod geom;

pub use color::{LinearRgb, Oklch};
pub use geom::{Camera, FiniteF64, Rect, Vec2, Vec2f32};
