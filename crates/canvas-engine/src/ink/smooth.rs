use canvas_math::Vec2;
use canvas_schema::InkPointDelta;
use core::f64::consts::TAU;

/// One-Euro-style speed-adaptive low-pass parameters for wet ink position smoothing:
/// heavy jitter rejection on slow mouse/trackpad drags, near-zero lag on fast arcs.
const MIN_CUTOFF_HZ: f64 = 3.6;
const SPEED_BETA: f64 = 0.025;
const MIN_ALPHA: f64 = 0.48;
const MAX_ALPHA: f64 = 0.96;

/// Maximum neighbor blend weight during endpoint-preserving post-stroke smoothing.
const COMMIT_MAX_WEIGHT: f64 = 0.22;
/// Cosine threshold below which sharp intentional corners (`> ~81 deg`) stay unsmoothed.
const CORNER_COS_MIN: f64 = 0.15;

/// Blend an incoming raw pointer world coordinate toward `last_world` using speed-adaptive EMA.
#[must_use]
pub(crate) fn smooth_wet_position(
    last_world: Vec2,
    raw_world: Vec2,
    dt_ms: u32,
    zoom: f64,
) -> Vec2 {
    let delta = raw_world - last_world;
    let step_world = (delta.x * delta.x + delta.y * delta.y).sqrt();
    if step_world <= 1e-9 || !step_world.is_finite() {
        return raw_world;
    }
    let elapsed_secs = f64::from(dt_ms.clamp(1, 100)) * 0.001;
    let speed_px_s = (step_world * zoom) / elapsed_secs;
    let cutoff_hz = MIN_CUTOFF_HZ + SPEED_BETA * speed_px_s;
    let tau = 1.0 / (TAU * cutoff_hz);
    let alpha = (1.0 / (1.0 + tau / elapsed_secs)).clamp(MIN_ALPHA, MAX_ALPHA);
    Vec2::new(
        last_world.x + delta.x * alpha,
        last_world.y + delta.y * alpha,
    )
}

/// Apply one gentle, angle-preserving Laplacian smoothing pass to interior stroke points on commit.
/// Endpoints (`0` and `len - 1`) remain exact, and sharp corners (`> ~80 deg`) stay crisp.
#[expect(clippy::cast_possible_truncation, reason = "ink deltas stored as f32")]
pub(crate) fn smooth_committed_deltas(origin: Vec2, points: &mut [InkPointDelta]) {
    if points.len() < 4 {
        return;
    }
    let mut abs = Vec::with_capacity(points.len());
    let mut cur = origin;
    for pt in points.iter() {
        cur = Vec2::new(cur.x + f64::from(pt.dx), cur.y + f64::from(pt.dy));
        abs.push(cur);
    }

    let mut smoothed = abs.clone();
    for i in 1..abs.len().saturating_sub(1) {
        let Some(&prev) = abs.get(i.saturating_sub(1)) else {
            continue;
        };
        let Some(&mid) = abs.get(i) else {
            continue;
        };
        let Some(&next) = abs.get(i.saturating_add(1)) else {
            continue;
        };
        let w = corner_preserving_weight(prev, mid, next);
        if w <= 0.0 {
            continue;
        }
        let center_w = 1.0 - 2.0 * w;
        if let Some(slot) = smoothed.get_mut(i) {
            *slot = Vec2::new(
                prev.x * w + mid.x * center_w + next.x * w,
                prev.y * w + mid.y * center_w + next.y * w,
            );
        }
    }

    let mut prev_pos = origin;
    for (pt, &pos) in points.iter_mut().zip(smoothed.iter()) {
        pt.dx = (pos.x - prev_pos.x) as f32;
        pt.dy = (pos.y - prev_pos.y) as f32;
        prev_pos = pos;
    }
}

fn corner_preserving_weight(prev: Vec2, mid: Vec2, next: Vec2) -> f64 {
    let v_in = mid - prev;
    let v_out = next - mid;
    let len_in = (v_in.x * v_in.x + v_in.y * v_in.y).sqrt();
    let len_out = (v_out.x * v_out.x + v_out.y * v_out.y).sqrt();
    if len_in <= 1e-6 || len_out <= 1e-6 {
        return 0.0;
    }
    let cos_theta = ((v_in.x * v_out.x + v_in.y * v_out.y) / (len_in * len_out)).clamp(-1.0, 1.0);
    let factor = ((cos_theta - CORNER_COS_MIN) / (1.0 - CORNER_COS_MIN)).clamp(0.0, 1.0);
    COMMIT_MAX_WEIGHT * factor
}
