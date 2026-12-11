//! World-space cell span math and static AABB classification helpers for `SpatialIndex`.

use crate::geometry::{SECTION_HEADER_GAP, SECTION_HEADER_HEIGHT, rotated_rect_aabb};
use crate::pack_viewport::cache::FastMap;
use canvas_math::Rect;
use canvas_schema::{Node, NodeKind, TextSizing};

pub(crate) const CELL_SIZE: f64 = 512.0;
pub(crate) const MACRO_CELL_SIZE: f64 = 4096.0;
pub(crate) const MAX_CELLS_PER_NODE: usize = 16;
pub(crate) const MAX_QUERY_CELLS: usize = 512;

#[derive(Debug, Clone, Copy)]
pub(crate) struct CellSpan {
    pub(crate) col_min: i32,
    pub(crate) col_max: i32,
    pub(crate) row_min: i32,
    pub(crate) row_max: i32,
}

impl CellSpan {
    pub(crate) fn cell_count(self) -> usize {
        let cols = (i64::from(self.col_max) - i64::from(self.col_min) + 1).max(0);
        let rows = (i64::from(self.row_max) - i64::from(self.row_min) + 1).max(0);
        usize::try_from(cols.saturating_mul(rows)).unwrap_or(usize::MAX)
    }
}

pub(crate) fn is_dynamic_bounds_node(node: &Node) -> bool {
    matches!(node.kind, NodeKind::Connector { .. })
        || matches!(&node.kind, NodeKind::Card { style, .. } if style.sizing != TextSizing::Fixed)
}

pub(crate) fn static_node_aabb(node: &Node) -> Rect {
    let base = rotated_rect_aabb(node.bounds, node.rotation_rad);
    let extra_top = match &node.kind {
        NodeKind::Section { .. } => SECTION_HEADER_HEIGHT + SECTION_HEADER_GAP + 4.0,
        NodeKind::Widget { .. } => crate::widget_header::WIDGET_HEADER_MAX_TOP_WORLD,
        _ => return base,
    };
    Rect::new(
        base.x,
        base.y - extra_top,
        base.width,
        base.height + extra_top,
    )
}

pub(crate) fn mark_rank(rank: u32, gen_tag: u32, seen_gen: &mut [u32], out_ranks: &mut Vec<u32>) {
    if let Some(slot) = seen_gen.get_mut(rank as usize)
        && *slot != gen_tag
    {
        *slot = gen_tag;
        out_ranks.push(rank);
    }
}

#[expect(clippy::cast_possible_truncation, reason = "clamped grid cell i32")]
pub(crate) fn cell_bounds_sized(rect: Rect, cell_size: f64) -> Option<CellSpan> {
    if ![rect.x, rect.y, rect.width, rect.height]
        .into_iter()
        .all(f64::is_finite)
    {
        return None;
    }
    let col_min = (rect.x / cell_size).floor();
    let col_max = ((rect.x + rect.width.max(0.0)) / cell_size).floor();
    let row_min = (rect.y / cell_size).floor();
    let row_max = ((rect.y + rect.height.max(0.0)) / cell_size).floor();
    let limit = f64::from(i32::MAX - 2);
    if [col_min, col_max, row_min, row_max]
        .into_iter()
        .any(|v| v.abs() > limit)
    {
        return None;
    }
    Some(CellSpan {
        col_min: col_min as i32,
        col_max: col_max as i32,
        row_min: row_min as i32,
        row_max: row_max as i32,
    })
}

pub(crate) fn insert_grid_cells(
    cells: &mut FastMap<(i32, i32), Vec<u32>>,
    rank: u32,
    aabb: Rect,
    cell_size: f64,
) -> bool {
    let Some(span) = cell_bounds_sized(aabb, cell_size)
        .filter(|s| (1..=MAX_CELLS_PER_NODE).contains(&s.cell_count()))
    else {
        return false;
    };
    for row in span.row_min..=span.row_max {
        for col in span.col_min..=span.col_max {
            cells.entry((col, row)).or_default().push(rank);
        }
    }
    true
}

pub(crate) fn remove_grid_cells(
    cells: &mut FastMap<(i32, i32), Vec<u32>>,
    rank: u32,
    aabb: Rect,
    cell_size: f64,
) {
    let Some(span) =
        cell_bounds_sized(aabb, cell_size).filter(|s| s.cell_count() <= MAX_CELLS_PER_NODE)
    else {
        return;
    };
    for row in span.row_min..=span.row_max {
        for col in span.col_min..=span.col_max {
            if let Some(bucket) = cells.get_mut(&(col, row)) {
                bucket.retain(|&r| r != rank);
            }
        }
    }
}

pub(crate) fn collect_grid_span(
    cells: &FastMap<(i32, i32), Vec<u32>>,
    span: CellSpan,
    gen_tag: u32,
    seen_gen: &mut [u32],
    out_ranks: &mut Vec<u32>,
) {
    for row in span.row_min..=span.row_max {
        for col in span.col_min..=span.col_max {
            if let Some(bucket) = cells.get(&(col, row)) {
                for &rank in bucket {
                    mark_rank(rank, gen_tag, seen_gen, out_ranks);
                }
            }
        }
    }
}

pub(crate) fn has_any_in_grid<F>(
    cells: &FastMap<(i32, i32), Vec<u32>>,
    cell_size: f64,
    area: Rect,
    mut hits_rank: F,
) -> Option<bool>
where
    F: FnMut(u32) -> bool,
{
    let span = cell_bounds_sized(area, cell_size).filter(|s| s.cell_count() <= MAX_QUERY_CELLS)?;
    for row in span.row_min..=span.row_max {
        for col in span.col_min..=span.col_max {
            if let Some(bucket) = cells.get(&(col, row))
                && bucket.iter().any(|&rank| hits_rank(rank))
            {
                return Some(true);
            }
        }
    }
    Some(false)
}

pub(crate) fn has_any_in_macro_grid<F>(
    macro_cells: &FastMap<(i32, i32), Vec<u32>>,
    area: Rect,
    hits_rank: F,
) -> bool
where
    F: FnMut(u32) -> bool,
{
    has_any_in_grid(macro_cells, MACRO_CELL_SIZE, area, hits_rank).unwrap_or(true)
}

pub(crate) fn estimate_count_in_macro_grid(
    macro_cells: &FastMap<(i32, i32), Vec<u32>>,
    area: Rect,
    fallback: usize,
) -> usize {
    let Some(span) =
        cell_bounds_sized(area, MACRO_CELL_SIZE).filter(|s| s.cell_count() <= MAX_QUERY_CELLS)
    else {
        return fallback;
    };
    let mut count = 0_usize;
    for row in span.row_min..=span.row_max {
        for col in span.col_min..=span.col_max {
            if let Some(bucket) = macro_cells.get(&(col, row)) {
                count = count.saturating_add(bucket.len());
            }
        }
    }
    count
}
