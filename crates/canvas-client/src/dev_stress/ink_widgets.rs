use super::{PresetSpec, ZGen, make_section, node_shell};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    ConnectorCap, ConnectorEndpoint, InkPointDelta, InkStroke, Node, NodeId, NodeKind,
};

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "ink point math fits f32"
)]
fn build_ink_points(seed: usize) -> Vec<InkPointDelta> {
    let (mut prev_x, mut prev_y, seed_f) = (0.0_f64, 0.0_f64, seed as f64);
    (1..=48_u32)
        .map(|step| {
            let t = f64::from(step) / 48.0;
            let nx = t * 210.0;
            let ny = (t * std::f64::consts::PI * 5.0 + seed_f * 0.6).sin() * 44.0
                + (t * std::f64::consts::PI * 2.0).cos() * 14.0;
            let pt = InkPointDelta {
                dx: (nx - prev_x) as f32,
                dy: (ny - prev_y) as f32,
                dt_ms: 8,
                pressure: (0.35 + 0.5 * (t * std::f64::consts::PI).sin()) as f32,
                tilt_x: 0.0,
                tilt_y: 0.0,
            };
            prev_x = nx;
            prev_y = ny;
            pt
        })
        .collect()
}

#[expect(clippy::cast_precision_loss, reason = "ink coordinates fit f64/f32")]
pub(super) fn build_ink_zone(
    spec: PresetSpec,
    origin_y: f64,
    min_width: f64,
    z: &mut ZGen,
) -> (Vec<Node>, f64) {
    let sec_id = "vstress-sec-ink";
    let width = min_width.max(140.0 + (spec.ink_cols as f64) * 242.0);
    let height = 130.0 + (spec.ink_count.div_ceil(spec.ink_cols) as f64) * 185.0;
    let mut nodes = vec![make_section(
        sec_id,
        format!("3. Dense & Translucent Ink ({} strokes)", spec.ink_count),
        Rect::new(0.0, origin_y, width, height),
        Oklch::new(0.94, 0.025, 155.0, 0.55),
        z,
    )];
    for i in 0..spec.ink_count {
        let ox = 80.0 + ((i % spec.ink_cols) as f64) * 242.0;
        let oy = origin_y + 110.0 + ((i / spec.ink_cols) as f64) * 185.0;
        let tr = i % 2 == 1;
        let kind = NodeKind::Ink(InkStroke {
            origin: Vec2::new(ox, oy),
            created_at_ms: 1_700_000_000_000_i64.saturating_add(i64::try_from(i).unwrap_or(0)),
            color: Oklch::new(
                if tr { 0.62 } else { 0.32 },
                0.17,
                ((i * 29) % 360) as f32,
                if tr { 0.45 } else { 1.0 },
            ),
            base_width: if tr { 10.0 } else { 3.5 },
            points: build_ink_points(i),
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
        });
        nodes.push(node_shell(
            format!("vstress-ink-{i}"),
            Some(sec_id),
            Rect::new(ox, oy - 62.0, 214.0, 124.0),
            z,
            kind,
        ));
    }
    (nodes, height)
}

fn make_widget_html(hue: usize, num: usize) -> String {
    format!(
        "<!doctype html><html><body style=\"margin:0;padding:16px;font:13px/1.4 system-ui;background:oklch(0.97 0.02 {hue});color:#18181b\">\
         <h3 style=\"margin:0 0 8px\">Stress Widget #{num}</h3>\
         <p style=\"margin:0 0 10px;opacity:.75\">Virtual perf widget (resets on open)</p>\
         <button id=\"b\" style=\"padding:6px 12px;border-radius:6px;border:1px solid #d4d4d8;background:#fff;cursor:pointer\">Clicks: 0</button>\
         <script>let n=0;const b=document.getElementById('b');b.onclick=()=>{{b.textContent='Clicks: '+(++n)}};</script></body></html>"
    )
}

#[expect(
    clippy::cast_precision_loss,
    reason = "connector/widget grid coordinates fit f64/f32"
)]
pub(super) fn build_widget_zone(spec: PresetSpec, bounds: Rect, z: &mut ZGen) -> Vec<Node> {
    let sec_id = "vstress-sec-widgets";
    let mut nodes = vec![make_section(
        sec_id,
        format!(
            "4. Live HTML Widgets ({} interactive, Z-Split)",
            spec.widget_count
        ),
        bounds,
        Oklch::new(0.94, 0.025, 310.0, 0.55),
        z,
    )];
    let card_count = spec.rows * spec.cols;
    let stride = (card_count / spec.connectors).max(1);
    let denom = card_count.saturating_sub(1).max(1);
    for i in 0..spec.connectors {
        let a = (i * stride) % denom;
        let b = (a + 1).min(card_count.saturating_sub(1));
        let kind = NodeKind::Connector {
            start: ConnectorEndpoint::Bound {
                node_id: NodeId(format!("vstress-card-{a}")),
                anchor: Vec2::new(1.0, 0.5),
                mode: None,
            },
            end: ConnectorEndpoint::Bound {
                node_id: NodeId(format!("vstress-card-{b}")),
                anchor: Vec2::new(0.0, 0.5),
                mode: None,
            },
            color: Oklch::new(0.48, 0.12, ((i * 37) % 360) as f32, 0.9),
            width: 2.5,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            routing: canvas_schema::ConnectorRouting::Elbow,
            label: (i % 4 == 0).then(|| format!("edge {}", i + 1)),
        };
        nodes.push(node_shell(
            format!("vstress-conn-{i}"),
            None,
            Rect::new(0.0, 0.0, 100.0, 100.0),
            z,
            kind,
        ));
    }
    for i in 0..spec.widget_count {
        let (hue, num) = (210 + i * 35, i + 1);
        let kind = NodeKind::Widget {
            bundle_id: format!("dev.perf.widget.{i}"),
            state_json: format!("{{\"clicks\":0,\"idx\":{i}}}"),
            title: Some(format!("Stress Widget #{num}")),
            html: Some(make_widget_html(hue, num)),
            snapshot_data_url: None,
            summary: Some(format!("Perf stress HTML widget #{num}")),
            error_message: None,
        };
        let rect = Rect::new(
            bounds.x + 60.0 + ((i % spec.widget_cols) as f64) * 520.0,
            bounds.y + 110.0 + ((i / spec.widget_cols) as f64) * 380.0,
            480.0,
            340.0,
        );
        nodes.push(node_shell(
            format!("vstress-widget-{i}"),
            Some(sec_id),
            rect,
            z,
            kind,
        ));
    }
    nodes
}
