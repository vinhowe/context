//! Pure-Rust SDF helpers matching `crates/canvas-shaders/wgsl/chunks/squircle.wgsl`
//! for pixel-identical headless rasterization (`Rect`, `Ellipse`, `Diamond`).

/// Decode `(shape_kind, is_hollow)` from packed `RectInstance.params.w = shape_code * 2 + hollow`.
#[must_use]
pub(super) fn decode_shape_mode(mode_raw: f32) -> (f32, bool) {
    let clamped = mode_raw.max(0.0);
    let shape_kind = ((clamped + 0.25) * 0.5).floor();
    let is_hollow = (clamped - shape_kind * 2.0) >= 0.5;
    (shape_kind, is_hollow)
}

#[must_use]
pub(super) fn sd_card_shape(shape_kind: f32, pos: (f32, f32), half: (f32, f32), r: f32) -> f32 {
    if shape_kind >= 1.5 {
        return sd_diamond(pos, half, r);
    }
    if shape_kind >= 0.5 {
        return sd_ellipse(pos, half);
    }
    sd_round_box(pos, half, r)
}

#[must_use]
pub(super) fn sd_round_box(pos: (f32, f32), half: (f32, f32), r: f32) -> f32 {
    let qx = pos.0.abs() - half.0 + r;
    let qy = pos.1.abs() - half.1 + r;
    let mx = qx.max(0.0);
    let my = qy.max(0.0);
    (mx * mx + my * my).sqrt() + qx.max(qy).min(0.0) - r
}

#[must_use]
fn sd_ellipse(pos: (f32, f32), half: (f32, f32)) -> f32 {
    let rx = half.0.max(0.001);
    let ry = half.1.max(0.001);
    let k0 = ((pos.0 / rx).powi(2) + (pos.1 / ry).powi(2)).sqrt();
    if k0 < 1e-5 {
        return -rx.min(ry);
    }
    let k1 = ((pos.0 / (rx * rx)).powi(2) + (pos.1 / (ry * ry)).powi(2)).sqrt();
    k0 * (k0 - 1.0) / k1.max(1e-6)
}

#[must_use]
fn sd_diamond(pos: (f32, f32), half: (f32, f32), r: f32) -> f32 {
    let rx = half.0.max(0.001);
    let ry = half.1.max(0.001);
    let edge_len = (rx * rx + ry * ry).sqrt();
    let area = (rx * ry).max(1e-4);
    let rc = r.max(0.0).min(0.25 * area / edge_len.max(1e-4));
    let scale = (1.0 - (rc * edge_len) / area).max(0.05);
    let sx = rx * scale;
    let sy = ry * scale;
    let qx = pos.0.abs();
    let qy = pos.1.abs();
    let off_x = qx - sx;
    let off_y = qy;
    let edge_x = -sx;
    let edge_y = sy;
    let denom = (edge_x * edge_x + edge_y * edge_y).max(1e-6);
    let proj = ((off_x * edge_x + off_y * edge_y) / denom).clamp(0.0, 1.0);
    let dx = off_x - edge_x * proj;
    let dy = off_y - edge_y * proj;
    let dist = (dx * dx + dy * dy).sqrt();
    let inside = (qx * sy + qy * sx) < (sx * sy);
    (if inside { -dist } else { dist }) - rc
}
