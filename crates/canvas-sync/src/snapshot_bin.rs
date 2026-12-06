//! Compact binary compressed board snapshot codec (`CANV1`: `postcard` + `lz4_flex`).
//!
//! Ink stroke geometry is encoded in Structure-of-Arrays (`SoA`) binary columns so
//! repetitive deltas/pressures/tilts compress 10-20x smaller than ASCII JSON while
//! remaining 100% bit-for-bit lossless. Non-ink nodes use JSON inside the same LZ4
//! stream to stay resilient to forward schema additions.

use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BoardId, ClientId, InkPointDelta, InkStroke, Node, NodeId, NodeKind, OpId, SyncServerMsg,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// HTTP `Content-Type` / `Accept` media type for `CANV1` binary snapshots.
pub const SNAPSHOT_BIN_MIME: &str = "application/vnd.canvas.snapshot+lz4";

const MAGIC: [u8; 4] = *b"CANV";
const VERSION: u8 = 1;
const HEADER_LEN: usize = 5;
const MAX_UNCOMPRESSED_SNAPSHOT_BYTES: usize = 128 * 1024 * 1024;
const MAX_STROKE_POINTS: usize = 500_000;

#[derive(Debug, Serialize, Deserialize)]
struct WireSnapshot {
    board_id: String,
    server_seq: u64,
    nodes: Vec<WireNode>,
    acked_ops: Vec<(String, u64)>,
    text_snapshot_b64: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
enum WireNode {
    Ink(Box<WireInkNode>),
    Json(String),
}

#[derive(Debug, Serialize, Deserialize)]
struct WireInkNode {
    id: String,
    parent: Option<String>,
    bounds: [f64; 4],
    rotation_rad: f64,
    z_order: String,
    extra_json: String,
    origin: [f64; 2],
    created_at_ms: i64,
    color: [f32; 4],
    base_width: f32,
    dx: Vec<f32>,
    dy: Vec<f32>,
    dt_ms: Vec<u32>,
    pressure: Vec<f32>,
    tilt_x: Vec<f32>,
    tilt_y: Vec<f32>,
    ocr_text: Option<String>,
    ocr_confidence: Option<f32>,
    ocr_lang: Option<String>,
    ocr_updated_at_ms: Option<i64>,
}

fn node_to_wire(node: &Node) -> Result<WireNode, String> {
    if let NodeKind::Ink(stroke) = &node.kind {
        let len = stroke.points.len();
        let mut dx = Vec::with_capacity(len);
        let mut dy = Vec::with_capacity(len);
        let mut dt_ms = Vec::with_capacity(len);
        let mut pressure = Vec::with_capacity(len);
        let mut tilt_x = Vec::with_capacity(len);
        let mut tilt_y = Vec::with_capacity(len);
        for pt in &stroke.points {
            dx.push(pt.dx);
            dy.push(pt.dy);
            dt_ms.push(pt.dt_ms);
            pressure.push(pt.pressure);
            tilt_x.push(pt.tilt_x);
            tilt_y.push(pt.tilt_y);
        }
        let extra_json = if node.extra.is_empty() {
            String::new()
        } else {
            serde_json::to_string(&node.extra)
                .map_err(|e| format!("encode ink node extra failed: {e}"))?
        };
        Ok(WireNode::Ink(Box::new(WireInkNode {
            id: node.id.0.clone(),
            parent: node.parent.as_ref().map(|p| p.0.clone()),
            bounds: [
                node.bounds.x,
                node.bounds.y,
                node.bounds.width,
                node.bounds.height,
            ],
            rotation_rad: node.rotation_rad,
            z_order: node.z_order.clone(),
            extra_json,
            origin: [stroke.origin.x, stroke.origin.y],
            created_at_ms: stroke.created_at_ms,
            color: [
                stroke.color.l,
                stroke.color.c,
                stroke.color.h,
                stroke.color.a,
            ],
            base_width: stroke.base_width,
            dx,
            dy,
            dt_ms,
            pressure,
            tilt_x,
            tilt_y,
            ocr_text: stroke.ocr_text.clone(),
            ocr_confidence: stroke.ocr_confidence,
            ocr_lang: stroke.ocr_lang.clone(),
            ocr_updated_at_ms: stroke.ocr_updated_at_ms,
        })))
    } else {
        let json =
            serde_json::to_string(node).map_err(|e| format!("encode node json failed: {e}"))?;
        Ok(WireNode::Json(json))
    }
}

fn wire_to_node(wire: WireNode) -> Result<Node, String> {
    match wire {
        WireNode::Json(json) => {
            serde_json::from_str::<Node>(&json).map_err(|e| format!("decode node json failed: {e}"))
        }
        WireNode::Ink(ink) => {
            let len = ink.dx.len();
            if len > MAX_STROKE_POINTS
                || ink.dy.len() != len
                || ink.dt_ms.len() != len
                || ink.pressure.len() != len
                || ink.tilt_x.len() != len
                || ink.tilt_y.len() != len
            {
                return Err("corrupt binary ink stroke column lengths".to_owned());
            }
            let mut points = Vec::with_capacity(len);
            for (((((dx, dy), dt_ms), pressure), tilt_x), tilt_y) in ink
                .dx
                .into_iter()
                .zip(ink.dy)
                .zip(ink.dt_ms)
                .zip(ink.pressure)
                .zip(ink.tilt_x)
                .zip(ink.tilt_y)
            {
                points.push(InkPointDelta {
                    dx,
                    dy,
                    dt_ms,
                    pressure,
                    tilt_x,
                    tilt_y,
                });
            }
            let extra: BTreeMap<String, serde_json::Value> = if ink.extra_json.is_empty() {
                BTreeMap::new()
            } else {
                serde_json::from_str(&ink.extra_json)
                    .map_err(|e| format!("decode ink extra json failed: {e}"))?
            };
            let node = Node {
                id: NodeId(ink.id),
                parent: ink.parent.map(NodeId),
                bounds: Rect::new(ink.bounds[0], ink.bounds[1], ink.bounds[2], ink.bounds[3]),
                rotation_rad: ink.rotation_rad,
                z_order: ink.z_order,
                kind: NodeKind::Ink(InkStroke {
                    origin: Vec2::new(ink.origin[0], ink.origin[1]),
                    created_at_ms: ink.created_at_ms,
                    color: Oklch::new(ink.color[0], ink.color[1], ink.color[2], ink.color[3]),
                    base_width: ink.base_width,
                    points,
                    ocr_text: ink.ocr_text,
                    ocr_confidence: ink.ocr_confidence,
                    ocr_lang: ink.ocr_lang,
                    ocr_updated_at_ms: ink.ocr_updated_at_ms,
                }),
                extra,
            };
            if !node.has_valid_geometry() {
                return Err("corrupt binary ink node geometry".to_owned());
            }
            Ok(node)
        }
    }
}

/// Encode a `SyncServerMsg::Snapshot` into a compact `CANV1` (`postcard` + `lz4_flex`) byte buffer.
///
/// # Errors
/// Returns an error if `msg` is not a `Snapshot` variant or if serialization fails.
pub fn encode_snapshot_bin(msg: &SyncServerMsg) -> Result<Vec<u8>, String> {
    let SyncServerMsg::Snapshot {
        board_id,
        server_seq,
        nodes,
        acked_ops,
        text_snapshot_b64,
    } = msg
    else {
        return Err("encode_snapshot_bin expects SyncServerMsg::Snapshot".to_owned());
    };

    let mut wire_nodes = Vec::with_capacity(nodes.len());
    for node in nodes {
        wire_nodes.push(node_to_wire(node)?);
    }
    let wire = WireSnapshot {
        board_id: board_id.0.clone(),
        server_seq: *server_seq,
        nodes: wire_nodes,
        acked_ops: acked_ops
            .iter()
            .map(|op| (op.client.0.clone(), op.seq))
            .collect(),
        text_snapshot_b64: text_snapshot_b64.clone(),
    };
    let raw = postcard::to_allocvec(&wire)
        .map_err(|e| format!("postcard encode snapshot failed: {e}"))?;
    if raw.len() > MAX_UNCOMPRESSED_SNAPSHOT_BYTES {
        return Err("snapshot exceeds maximum uncompressed size".to_owned());
    }
    let compressed = lz4_flex::block::compress_prepend_size(&raw);
    let mut out = Vec::with_capacity(HEADER_LEN + compressed.len());
    out.extend_from_slice(&MAGIC);
    out.push(VERSION);
    out.extend_from_slice(&compressed);
    Ok(out)
}

pub(crate) fn parse_canv1_header(bytes: &[u8]) -> Result<(&[u8], usize), &'static str> {
    let Some(header) = bytes.get(..HEADER_LEN) else {
        return Err("binary snapshot truncated header");
    };
    if header.get(..4) != Some(&MAGIC[..]) {
        return Err("binary snapshot invalid magic");
    }
    if header.get(4) != Some(&VERSION) {
        return Err("binary snapshot unsupported version");
    }
    let Some(payload) = bytes.get(HEADER_LEN..) else {
        return Err("binary snapshot missing payload");
    };
    let Some(size_bytes) = payload.get(..4) else {
        return Err("binary snapshot missing uncompressed length");
    };
    let len_arr: [u8; 4] = size_bytes
        .try_into()
        .map_err(|_| "binary snapshot invalid length prefix")?;
    let declared_len = u32::from_le_bytes(len_arr) as usize;
    if declared_len > MAX_UNCOMPRESSED_SNAPSHOT_BYTES {
        return Err("binary snapshot exceeds max uncompressed size");
    }
    Ok((payload, declared_len))
}

/// Decode a `CANV1` (`postcard` + `lz4_flex`) binary buffer back into `SyncServerMsg::Snapshot`.
///
/// # Errors
/// Returns an error on bad magic/version, oversized decompressed header, corrupt LZ4, or invalid payload.
pub fn decode_snapshot_bin(bytes: &[u8]) -> Result<SyncServerMsg, String> {
    let (payload, _declared_len) = parse_canv1_header(bytes).map_err(str::to_owned)?;
    let raw = lz4_flex::block::decompress_size_prepended(payload)
        .map_err(|e| format!("lz4 decompress snapshot failed: {e}"))?;
    let wire: WireSnapshot =
        postcard::from_bytes(&raw).map_err(|e| format!("postcard decode snapshot failed: {e}"))?;
    let mut nodes = Vec::with_capacity(wire.nodes.len());
    for wn in wire.nodes {
        nodes.push(wire_to_node(wn)?);
    }
    Ok(SyncServerMsg::Snapshot {
        board_id: BoardId(wire.board_id),
        server_seq: wire.server_seq,
        nodes,
        acked_ops: wire
            .acked_ops
            .into_iter()
            .map(|(client, seq)| OpId {
                client: ClientId(client),
                seq,
            })
            .collect(),
        text_snapshot_b64: wire.text_snapshot_b64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use canvas_schema::CardStyle;

    #[test]
    fn canv1_round_trips_1532_ink_strokes_losslessly_and_shrinks_wire_size() {
        let mut nodes = Vec::with_capacity(1544);
        let sample_points: Vec<InkPointDelta> = (0_u16..26)
            .map(|j| InkPointDelta {
                dx: 2.25 + f32::from(j) * 0.05,
                dy: 0.75,
                dt_ms: 4,
                pressure: 0.55,
                tilt_x: 0.0,
                tilt_y: 0.0,
            })
            .collect();
        for i in 0..1532 {
            nodes.push(Node {
                id: NodeId(format!("stroke-{i}")),
                parent: None,
                bounds: Rect::new(
                    f64::from(i % 20) * 120.0,
                    f64::from(i / 20) * 60.0,
                    100.0,
                    40.0,
                ),
                rotation_rad: 0.0,
                z_order: format!("a{i:05}"),
                kind: NodeKind::Ink(InkStroke {
                    origin: Vec2::new(f64::from(i % 20) * 120.0, f64::from(i / 20) * 60.0),
                    created_at_ms: 1_700_000_000_000 + i64::from(i),
                    color: Oklch::new(0.25, 0.02, 240.0, 1.0),
                    base_width: 2.5,
                    points: sample_points.clone(),
                    ocr_text: None,
                    ocr_confidence: None,
                    ocr_lang: None,
                    ocr_updated_at_ms: None,
                }),
                extra: BTreeMap::new(),
            });
        }
        for i in 0..12 {
            nodes.push(Node {
                id: NodeId(format!("card-{i}")),
                parent: None,
                bounds: Rect::new(f64::from(i) * 320.0, 0.0, 300.0, 150.0),
                rotation_rad: 0.0,
                z_order: format!("b{i:03}"),
                kind: NodeKind::Card {
                    text_key: format!("card-{i}"),
                    fill: Oklch::new(0.98, 0.01, 240.0, 1.0),
                    style: CardStyle::default(),
                },
                extra: BTreeMap::new(),
            });
        }

        let snapshot = SyncServerMsg::Snapshot {
            board_id: BoardId("brd_self_context".to_owned()),
            server_seq: 24,
            nodes,
            acked_ops: vec![OpId {
                client: ClientId("ipad-1".to_owned()),
                seq: 7,
            }],
            text_snapshot_b64: Some("AQIDBA==".to_owned()),
        };

        let json_bytes = serde_json::to_vec(&snapshot).expect("json");
        let bin_bytes = encode_snapshot_bin(&snapshot).expect("canv1 encode");
        let decoded = decode_snapshot_bin(&bin_bytes).expect("canv1 decode");

        assert_eq!(decoded, snapshot);
        // Binary SoA + LZ4 must be at least 5x smaller than JSON on GoodNotes-scale ink boards.
        assert!(
            bin_bytes.len() * 5 < json_bytes.len(),
            "expected >=5x compression ratio, got bin={} json={}",
            bin_bytes.len(),
            json_bytes.len()
        );
    }

    #[test]
    fn canv1_rejects_bad_magic_version_and_oversized_length_prefix() {
        assert!(decode_snapshot_bin(b"BAD!").is_err());
        assert!(decode_snapshot_bin(b"CANV\x02\x00\x00\x00\x00").is_err());
        let mut bomb = Vec::new();
        bomb.extend_from_slice(b"CANV");
        bomb.push(1);
        bomb.extend_from_slice(&u32::MAX.to_le_bytes());
        bomb.extend_from_slice(&[0u8; 8]);
        assert!(decode_snapshot_bin(&bomb).is_err());
    }

    #[test]
    fn canv1_rejects_corrupt_wire_ink_columns_extra_json_and_non_finite_floats() {
        let pack = |nodes: Vec<WireNode>| {
            let raw = postcard::to_allocvec(&WireSnapshot {
                board_id: "b".to_owned(),
                server_seq: 1,
                nodes,
                acked_ops: Vec::new(),
                text_snapshot_b64: None,
            })
            .unwrap();
            let mut out = Vec::from(&b"CANV\x01"[..]);
            out.extend_from_slice(&lz4_flex::block::compress_prepend_size(&raw));
            out
        };
        let base_ink = || WireInkNode {
            id: "i1".to_owned(),
            parent: None,
            bounds: [0.0, 0.0, 40.0, 20.0],
            rotation_rad: 0.0,
            z_order: "a0".to_owned(),
            extra_json: String::new(),
            origin: [0.0, 0.0],
            created_at_ms: 1,
            color: [0.2, 0.0, 0.0, 1.0],
            base_width: 2.0,
            dx: vec![0.0, 5.0],
            dy: vec![0.0, 5.0],
            dt_ms: vec![0, 4],
            pressure: vec![0.5, 0.5],
            tilt_x: vec![0.0, 0.0],
            tilt_y: vec![0.0, 0.0],
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
        };

        let mut mismatch = base_ink();
        mismatch.dy.pop();
        assert!(decode_snapshot_bin(&pack(vec![WireNode::Ink(Box::new(mismatch))])).is_err());

        let mut bad_extra = base_ink();
        bad_extra.extra_json = "{not-json".to_owned();
        assert!(decode_snapshot_bin(&pack(vec![WireNode::Ink(Box::new(bad_extra))])).is_err());

        let mut nan_bounds = base_ink();
        nan_bounds.bounds[0] = f64::NAN;
        assert!(decode_snapshot_bin(&pack(vec![WireNode::Ink(Box::new(nan_bounds))])).is_err());

        assert!(decode_snapshot_bin(&pack(vec![WireNode::Json("{bad".to_owned())])).is_err());
    }
}
