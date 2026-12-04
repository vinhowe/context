use canvas_client::{
    IconMeshRange, TOOLBAR_MESH_PACK_MAGIC, ToolbarIconMeta, build_context_logo_mesh_pack,
    build_toolbar_mesh_pack,
};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PackMeta {
    icons: Vec<ToolbarIconMeta>,
    ranges: Vec<IconMeshRange>,
}

struct PackHeader {
    vert_f32: usize,
    idx_u32: usize,
    bez_f32: usize,
    ch_f32: usize,
    tile_f32: usize,
    meta: PackMeta,
}

fn u32_at(pack: &[u8], off: usize) -> Option<u32> {
    let bytes: [u8; 4] = pack.get(off..off + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(bytes))
}

fn unpack(pack: &[u8]) -> Option<PackHeader> {
    if u32_at(pack, 0)? != TOOLBAR_MESH_PACK_MAGIC {
        return None;
    }
    let vert_f32 = u32_at(pack, 4)? as usize;
    let idx_u32 = u32_at(pack, 8)? as usize;
    let bez_f32 = u32_at(pack, 12)? as usize;
    let ch_f32 = u32_at(pack, 16)? as usize;
    let tile_f32 = u32_at(pack, 20)? as usize;
    let meta_len = u32_at(pack, 24)? as usize;
    let meta_off = 32 + (vert_f32 + idx_u32 + bez_f32 + ch_f32 + tile_f32) * 4;
    if meta_off + meta_len != pack.len() {
        return None;
    }
    let meta: PackMeta = serde_json::from_slice(pack.get(meta_off..)?).ok()?;
    Some(PackHeader {
        vert_f32,
        idx_u32,
        bez_f32,
        ch_f32,
        tile_f32,
        meta,
    })
}

#[test]
fn context_logo_pack_round_trips_header_and_metadata() {
    let pack = build_context_logo_mesh_pack();
    let Some(hdr) = unpack(&pack) else {
        panic!("invalid context logo pack");
    };
    assert_eq!(hdr.vert_f32 % 12, 0);
    assert!(hdr.vert_f32 > 12_000);
    assert!(hdr.idx_u32 > 10_000);
    assert_eq!(
        (hdr.bez_f32, hdr.ch_f32, hdr.tile_f32),
        (60 * 12, 10 * 8, 8)
    );
    assert_eq!(hdr.meta.icons.len(), 1);
    assert_eq!(
        hdr.meta.icons.first().map(|i| i.id.as_str()),
        Some("context-logo")
    );
    assert_eq!(
        hdr.meta.ranges.first().map(|r| r.index_count as usize),
        Some(hdr.idx_u32)
    );
}

#[test]
fn bundled_toolbar_asset_builds_all_twelve_icons() {
    let json = include_str!("../../../apps/canvas-web/src/lib/gpu/toolbar-icons-bezier.json");
    let pack = build_toolbar_mesh_pack(json);
    let Some(hdr) = unpack(&pack) else {
        panic!("invalid bundled toolbar pack");
    };
    assert_eq!(hdr.meta.icons.len(), 12);
    assert_eq!(hdr.meta.ranges.len(), 12);
    assert!(hdr.vert_f32 / 12 > 5_000);
    for rg in &hdr.meta.ranges {
        assert!(rg.index_count > 100);
    }
}
