//! Deterministic 4-zone stress benchmark generator (`standard` 1x and `mega` 10x).
//! Single source of truth shared by Web (`apps/canvas-web`) and iPad (`apps/canvas-ipad`).

mod ink_widgets;

use canvas_math::{Oklch, Rect};
use canvas_schema::{
    BlobHash, CardChrome, CardStyle, MediaSource, Node, NodeId, NodeKind, TextAlign, TextFont,
    TextSizing,
};
use ink_widgets::{build_ink_zone, build_widget_zone};
use serde::Serialize;
use std::collections::BTreeMap;

/// Supported virtual stress benchmark presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DevStressPreset {
    Standard,
    Mega,
}

impl DevStressPreset {
    #[must_use]
    pub fn parse(raw: &str) -> Self {
        match raw {
            "mega" | "dev:perf-stress-mega" => Self::Mega,
            _ => Self::Standard,
        }
    }

    #[must_use]
    pub const fn board_id(self) -> &'static str {
        match self {
            Self::Standard => "dev:perf-stress",
            Self::Mega => "dev:perf-stress-mega",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub(super) struct PresetSpec {
    pub rows: usize,
    pub cols: usize,
    pub connectors: usize,
    pub media_count: usize,
    pub hdr_media_count: usize,
    pub ink_count: usize,
    pub ink_cols: usize,
    pub widget_count: usize,
    pub widget_cols: usize,
}

const STANDARD_SPEC: PresetSpec = PresetSpec {
    rows: 8,
    cols: 9,
    connectors: 24,
    media_count: 8,
    hdr_media_count: 2,
    ink_count: 60,
    ink_cols: 10,
    widget_count: 4,
    widget_cols: 2,
};

const MEGA_SPEC: PresetSpec = PresetSpec {
    rows: 24,
    cols: 24,
    connectors: 160,
    media_count: 24,
    hdr_media_count: 6,
    ink_count: 300,
    ink_cols: 25,
    widget_count: 8,
    widget_cols: 4,
};

const TEXT_SAMPLES: [&str; 4] = [
    "# Frame Budget\nTarget **8.33ms** on 120Hz ProMotion.\n- Measure `wasmPrepMs` + `gpuMs`\n- Formula: $$R = \\frac{\\sum \\max(0, \\Delta t - B)}{T}$$",
    "## Spatial Culling\nViewport frustum skips offscreen nodes.\n1. R-tree query in `O(log n)`\n2. Pack camera-relative floats\n- Check $\\alpha \\in [0, 1]$",
    "### Slug Bézier Curves\nQuadratic curves evaluated in fragment shader:\n$$B(t) = (1-t)^2 P_0 + 2(1-t)t P_1 + t^2 P_2$$",
    "## Mipmap LOD\nTrilinear sampling eliminates 4K photo aliasing during pinch-zoom.\n- Clamp base to `3072px`\n- Generate full `log2` chain",
];

const CARD_FILLS: [Oklch; 4] = [
    Oklch::new(0.98, 0.01, 90.0, 1.0),
    Oklch::new(0.96, 0.03, 240.0, 1.0),
    Oklch::new(0.96, 0.03, 150.0, 1.0),
    Oklch::new(0.97, 0.03, 65.0, 1.0),
];

const STANDARD_MEDIA_SLOTS: [(f64, f64, f64, f64, f64); 8] = [
    (60.0, 90.0, 640.0, 360.0, 0.0),
    (740.0, 90.0, 640.0, 360.0, 0.02),
    (1420.0, 90.0, 760.0, 428.0, -0.02),
    (60.0, 500.0, 960.0, 540.0, 0.0),
    (1060.0, 540.0, 1100.0, 619.0, 0.015),
    (60.0, 1120.0, 680.0, 383.0, -0.015),
    (780.0, 1200.0, 680.0, 383.0, 0.0),
    (1500.0, 1200.0, 680.0, 383.0, 0.02),
];

#[derive(Debug, Serialize)]
pub struct StressCardText {
    pub id: String,
    pub text: String,
}

#[derive(Debug, Serialize)]
struct DevStressSceneWire<'a> {
    board_id: &'a str,
    nodes: Vec<Node>,
    texts: Vec<StressCardText>,
}

pub(super) struct ZGen(u32);

impl ZGen {
    pub fn next(&mut self) -> String {
        let s = format!("a{:05}", self.0);
        self.0 = self.0.saturating_add(1);
        s
    }
}

struct MediaSlot {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    rot: f64,
}

pub(super) fn node_shell(
    id: String,
    parent: Option<&str>,
    bounds: Rect,
    z: &mut ZGen,
    kind: NodeKind,
) -> Node {
    Node {
        id: NodeId(id),
        parent: parent.map(|p| NodeId(p.to_owned())),
        bounds,
        rotation_rad: 0.0,
        z_order: z.next(),
        kind,
        extra: BTreeMap::new(),
    }
}

pub(super) fn make_section(
    id: &str,
    title: String,
    bounds: Rect,
    fill: Oklch,
    z: &mut ZGen,
) -> Node {
    node_shell(
        id.to_owned(),
        None,
        bounds,
        z,
        NodeKind::Section { title, fill },
    )
}

#[expect(clippy::cast_precision_loss, reason = "grid indices fit in f64")]
fn build_text_zone(spec: PresetSpec, z: &mut ZGen) -> (Vec<Node>, Vec<StressCardText>, Rect) {
    let sec_id = "vstress-sec-text";
    let card_count = spec.rows * spec.cols;
    let bounds = Rect::new(
        0.0,
        0.0,
        76.0 + (spec.cols as f64) * 276.0,
        116.0 + (spec.rows as f64) * 218.0,
    );
    let mut nodes = vec![make_section(
        sec_id,
        format!(
            "1. Text, KaTeX & Connectors ({card_count} cards, {} edges)",
            spec.connectors
        ),
        bounds,
        Oklch::new(0.94, 0.02, 250.0, 0.55),
        z,
    )];
    let mut texts = Vec::with_capacity(card_count);
    for idx in 0..card_count {
        let (row, col) = (idx / spec.cols, idx % spec.cols);
        let id = format!("vstress-card-{idx}");
        let fill = CARD_FILLS.get(idx % 4).copied().unwrap_or(CARD_FILLS[0]);
        let sample = TEXT_SAMPLES.get(idx % 4).copied().unwrap_or("");
        let kind = NodeKind::Card {
            text_key: format!("card:{id}"),
            fill,
            style: CardStyle {
                chrome: CardChrome::Card,
                sizing: TextSizing::AutoHeight,
                align: TextAlign::Left,
                font: if idx % 2 == 0 {
                    TextFont::Sans
                } else {
                    TextFont::Serif
                },
                base_font_size: 14.0,
                text_color: None,
                ..CardStyle::default()
            },
        };
        let rect = Rect::new(
            40.0 + (col as f64) * 276.0,
            80.0 + (row as f64) * 218.0,
            256.0,
            196.0,
        );
        nodes.push(node_shell(id.clone(), Some(sec_id), rect, z, kind));
        texts.push(StressCardText {
            id,
            text: format!("{sample}\n\nCard #{}", idx + 1),
        });
    }
    (nodes, texts, bounds)
}

#[expect(clippy::cast_precision_loss, reason = "media slot indices fit in f64")]
fn media_slots(preset: DevStressPreset, count: usize, ox: f64) -> (Vec<MediaSlot>, f64, f64) {
    if preset == DevStressPreset::Standard {
        let slots = STANDARD_MEDIA_SLOTS
            .iter()
            .map(|&(dx, y, w, h, rot)| MediaSlot {
                x: ox + dx,
                y,
                w,
                h,
                rot,
            })
            .collect();
        return (slots, 2240.0, 1860.0);
    }
    let cols = 4_usize;
    let rows = count.div_ceil(cols);
    let slots = (0..count)
        .map(|i| {
            let rot = match i % 3 {
                0 => 0.0,
                1 => 0.015,
                _ => -0.015,
            };
            MediaSlot {
                x: ox + 60.0 + ((i % cols) as f64) * 680.0,
                y: 90.0 + ((i / cols) as f64) * 400.0,
                w: 640.0,
                h: 360.0,
                rot,
            }
        })
        .collect();
    (
        slots,
        80.0 + (cols as f64) * 680.0,
        140.0 + (rows as f64) * 400.0,
    )
}

fn build_media_zone(
    preset: DevStressPreset,
    spec: PresetSpec,
    blob_hashes: &[String],
    origin_x: f64,
    z: &mut ZGen,
) -> (Vec<Node>, f64, f64) {
    let sec_id = "vstress-sec-media";
    let (slots, width, height) = media_slots(preset, spec.media_count, origin_x);
    let has_hdr = blob_hashes.len() >= 3;
    let sdr_count = spec.media_count.saturating_sub(spec.hdr_media_count);
    let summary = if has_hdr {
        format!("{sdr_count} SDR, {} HDR PQ", spec.hdr_media_count)
    } else {
        format!(
            "{} images",
            if blob_hashes.is_empty() {
                0
            } else {
                spec.media_count
            }
        )
    };
    let mut nodes = vec![make_section(
        sec_id,
        format!("2. Media & Mipmap Gallery ({summary})"),
        Rect::new(origin_x, 0.0, width, height),
        Oklch::new(0.94, 0.025, 45.0, 0.55),
        z,
    )];
    let sdr_pool = blob_hashes.len().min(2);
    if sdr_pool > 0 {
        for (i, s) in slots.iter().enumerate() {
            let hash = if has_hdr && i >= sdr_count {
                blob_hashes.get(2)
            } else {
                blob_hashes.get(i % sdr_pool)
            };
            if let Some(blob) = hash {
                let kind = NodeKind::Media {
                    source: MediaSource::Image {
                        blob: BlobHash(blob.clone()),
                        mime: "image/png".to_owned(),
                    },
                    is_locked: false,
                };
                let mut node = node_shell(
                    format!("vstress-media-{i}"),
                    Some(sec_id),
                    Rect::new(s.x, s.y, s.w, s.h),
                    z,
                    kind,
                );
                node.rotation_rad = s.rot;
                nodes.push(node);
            }
        }
    }
    (nodes, width, height)
}

/// Build the deterministic 4-zone stress benchmark payload as JSON (`{ board_id, nodes, texts }`).
#[expect(
    clippy::cast_precision_loss,
    reason = "widget zone grid dimensions fit in f64"
)]
#[must_use]
pub fn build_dev_stress_scene_json(preset_raw: &str, blob_hashes_json: &str) -> String {
    let preset = DevStressPreset::parse(preset_raw);
    let blob_hashes: Vec<String> = serde_json::from_str(blob_hashes_json).unwrap_or_default();
    let spec = match preset {
        DevStressPreset::Standard => STANDARD_SPEC,
        DevStressPreset::Mega => MEGA_SPEC,
    };
    let mut z = ZGen(1);
    let (mut nodes, texts, text_bounds) = build_text_zone(spec, &mut z);
    let media_origin_x = text_bounds.width + 120.0;
    let (media_nodes, media_w, media_h) =
        build_media_zone(preset, spec, &blob_hashes, media_origin_x, &mut z);
    let ink_origin_y = text_bounds.height.max(media_h) + 100.0;
    let (ink_nodes, ink_h) = build_ink_zone(spec, ink_origin_y, text_bounds.width, &mut z);
    let widget_w = media_w.max(120.0 + (spec.widget_cols as f64) * 520.0);
    let widget_h = ink_h.max(190.0 + (spec.widget_count.div_ceil(spec.widget_cols) as f64) * 380.0);
    let widget_nodes = build_widget_zone(
        spec,
        Rect::new(media_origin_x, ink_origin_y, widget_w, widget_h),
        &mut z,
    );
    nodes.extend(media_nodes);
    nodes.extend(ink_nodes);
    nodes.extend(widget_nodes);
    serde_json::to_string(&DevStressSceneWire {
        board_id: preset.board_id(),
        nodes,
        texts,
    })
    .unwrap_or_else(|_| r#"{"board_id":"","nodes":[],"texts":[]}"#.to_owned())
}
