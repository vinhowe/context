//! `FrameScratch` tile-bake execution and `CanvasEngine` public Sparse Quadtree Tile Pyramid API.

use super::{
    TileBakeFrame, TileBakeSource, TileBakeSpec, TileCompositeQuad, child_tile_keys,
    pack_tile_quad_floats, tile_world_rect,
};
use crate::CanvasEngine;
use crate::frame::{FrameInput, FrameScratch, pack_env_from_input};
use crate::layout_cache::PerFrameTextMemo;
use crate::pack_media::finalize_image_assets_epoch;
use crate::pack_viewport::cache::FastSet;
use crate::pack_viewport::cull::{collect_static_visible_only, evaluate_visible_node};
use crate::pack_viewport::{VisibleNode, pack_static_viewport_frame};
use crate::scene::EffectiveScene;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::NodeId;
use canvas_sync::TextCrdt;

impl FrameScratch {
    /// Configure the host GPU `texture_2d_array` layer capacity (`0` disables the tile pyramid).
    pub fn set_tile_pool_capacity(&mut self, capacity: u16) {
        self.tile_planner.set_capacity(capacity);
        self.last_tile_bake_spec = None;
    }

    /// Force-invalidate every cached GPU tile layer (e.g. on device lost or pixel-format switch).
    pub fn invalidate_tile_pool(&mut self) {
        self.tile_planner.invalidate_all();
        self.last_tile_bake_spec = None;
    }

    /// Number of dirty `512×512` tile layers queued to bake before compositing this frame (`0..=2`).
    #[must_use]
    pub fn pending_tile_bake_count(&self) -> usize {
        self.tile_planner.pending_bakes().len()
    }

    /// Flat 12-float-per-quad array of visible composited tile quads (`empty` in direct-vector mode).
    #[must_use]
    pub fn tile_composite_floats(&self) -> &[f32] {
        self.tile_planner.composite_floats()
    }

    /// Number of visible composited tile quads emitted for this frame.
    #[must_use]
    pub fn tile_composite_quad_count(&self) -> usize {
        self.tile_planner.composite_floats().len() / super::TILE_QUAD_FLOATS
    }

    /// Borrow the most recently prepared tile-bake GPU staging buffers without rebuilding.
    #[must_use]
    pub fn last_tile_bake_frame(&self) -> Option<TileBakeFrame<'_>> {
        let spec = self.last_tile_bake_spec?;
        Some(self.borrow_tile_bake_frame(spec))
    }

    /// Whether additional dirty visible tiles remain queued to bake on subsequent frames.
    #[must_use]
    pub(crate) const fn has_dirty_tiles(&self) -> bool {
        self.tile_planner.has_more_dirty_visible()
    }

    /// Pack static scene geometry intersecting pending tile `bake_idx` into `tile_bake_bufs`.
    pub fn build_tile_bake_frame<T: TextCrdt>(
        &mut self,
        bake_idx: usize,
        input: &mut FrameInput<'_, T>,
    ) -> Option<TileBakeFrame<'_>> {
        let spec = self.tile_planner.pending_bakes().get(bake_idx).copied()?;
        self.tile_planner.mark_pending_bake_prepared(bake_idx);
        self.tile_bake_bufs.clear_per_frame();
        self.tile_bake_composite_floats.clear();
        if let TileBakeSource::DownsampleChildren { layers } = spec.source {
            if let Some(child_keys) = child_tile_keys(spec.key) {
                let mut quads: Vec<TileCompositeQuad> = Vec::with_capacity(4);
                for (ck, layer_opt) in child_keys.into_iter().zip(layers) {
                    if let Some(layer) = layer_opt {
                        quads.push(TileCompositeQuad {
                            world_rect: tile_world_rect(ck),
                            uv: [0.0, 0.0, 1.0, 1.0],
                            layer,
                            opacity: 1.0,
                        });
                    }
                }
                pack_tile_quad_floats(
                    &quads,
                    Vec2::new(spec.world_rect.x, spec.world_rect.y),
                    &mut self.tile_bake_composite_floats,
                );
            }
            self.last_tile_bake_spec = Some(spec);
            return Some(self.borrow_tile_bake_frame(spec));
        }

        self.spatial_index.sync(input.doc);
        self.bufs.ink_cache.sync_theme(spec.is_dark);
        self.bufs.ink_cache.sync_doc(input.doc, &self.spatial_index);
        self.tile_bake_bufs.image_dedup.sync_doc(input.doc);

        self.spatial_index.query_visible_ranks(
            spec.world_rect,
            &[],
            &mut self.tile_bake_ranks_scratch,
        );

        let memo_text = PerFrameTextMemo::with_backing(
            input.text,
            &input.doc.id,
            core::mem::take(&mut self.text_memo_backing),
        );
        let scene = match input.layout {
            Some((rt, font_gen)) => {
                EffectiveScene::live_with_layout(input.doc, input.tool, input.peers, rt, font_gen)
            }
            None => EffectiveScene::live(input.doc, input.tool, input.peers),
        };
        let tile_cam = Camera {
            origin: Vec2::new(spec.world_rect.x, spec.world_rect.y),
            zoom: spec.tile_zoom,
        };
        let tile_vp = Vec2::new(spec.tile_logical_px, spec.tile_logical_px);

        let mut merged_excluded = FastSet::default();
        let excluded_ref: &FastSet<NodeId> = if self.tile_planner.hot_ink_set().is_empty() {
            self.retained.excluded_ids()
        } else {
            merged_excluded.extend(self.retained.excluded_ids().iter().cloned());
            merged_excluded.extend(self.tile_planner.hot_ink_set().iter().cloned());
            &merged_excluded
        };

        core::mem::swap(&mut self.bufs.ink_cache, &mut self.tile_bake_bufs.ink_cache);
        let tile_visible = collect_static_visible_only(
            &mut self.spatial_index,
            &self.tile_bake_ranks_scratch,
            (excluded_ref, &mut self.tile_bake_bufs.ink_cache),
            &scene,
            (&memo_text, input.doc, spec.world_rect, tile_cam),
        );
        let env = pack_env_from_input(input, &scene, &memo_text, (tile_cam, tile_vp));
        let _ = pack_static_viewport_frame(
            &tile_visible,
            &env,
            &mut self.slug,
            input.slug_cache,
            &mut self.tile_bake_bufs,
        );
        core::mem::swap(&mut self.bufs.ink_cache, &mut self.tile_bake_bufs.ink_cache);

        self.text_memo_backing = memo_text.into_backing();
        finalize_image_assets_epoch(
            &self.tile_bake_bufs.image_assets,
            &mut self.tile_bake_assets_hash,
            &mut self.tile_bake_assets_epoch,
        );
        self.last_tile_bake_spec = Some(spec);
        Some(self.borrow_tile_bake_frame(spec))
    }

    #[expect(clippy::cast_possible_truncation, reason = "tile bake uniforms f32")]
    fn borrow_tile_bake_frame(&self, spec: TileBakeSpec) -> TileBakeFrame<'_> {
        TileBakeFrame {
            layer: spec.layer,
            tile_px: spec.tile_px,
            origin_x: spec.world_rect.x,
            origin_y: spec.world_rect.y,
            viewport_w: spec.tile_logical_px as f32,
            viewport_h: spec.tile_logical_px as f32,
            zoom: spec.tile_zoom as f32,
            dpr: spec.dpr as f32,
            is_dark: spec.is_dark,
            rect_floats: &self.tile_bake_bufs.rect_floats,
            ink_floats: &self.tile_bake_bufs.ink_floats,
            draw_ops: &self.tile_bake_bufs.draw_ops,
            glyph_floats: &self.tile_bake_bufs.glyph_floats,
            slug_curves: &self.slug.curves,
            slug_bands: &self.slug.bands,
            slug_epoch: self.slug.epoch,
            image_quad_floats: &self.tile_bake_bufs.image_quad_floats,
            image_assets: &self.tile_bake_bufs.image_assets,
            image_assets_epoch: self.tile_bake_assets_epoch,
            tile_composite_floats: &self.tile_bake_composite_floats,
        }
    }

    /// Collect LSM hot newly-committed strokes to draw live on top of cached tiles.
    pub(crate) fn collect_hot_tile_overlay_nodes<'a, T: TextCrdt>(
        &self,
        scene: &EffectiveScene<'a>,
        memo_text: &PerFrameTextMemo<'_, T>,
        view: (Rect, f64),
        out: &mut Vec<VisibleNode<'a>>,
    ) {
        for id in self.tile_planner.hot_ink_ids() {
            let Some(node) = scene.doc.nodes.get(id) else {
                continue;
            };
            let rank = self.spatial_index.rank_of(id);
            if let Some(vis) = evaluate_visible_node(node, rank, scene, memo_text, view) {
                out.push(vis);
            }
        }
    }
}

impl CanvasEngine {
    /// Enable the Rust-planned Sparse Quadtree Tile Pyramid with `capacity` GPU `512×512` layers
    /// (`0` disables; recommended `64` on WebGPU, `48` on iPad Metal).
    pub fn set_tile_pool_capacity(&mut self, capacity: u16) {
        self.scratch.set_tile_pool_capacity(capacity);
    }

    /// Invalidate every cached GPU tile layer (call after device lost or surface pixel-format change).
    pub fn invalidate_tile_pool(&mut self) {
        self.scratch.invalidate_tile_pool();
    }

    /// Number of dirty `512×512` tile layers queued to bake before compositing this frame.
    #[must_use]
    pub fn pending_tile_bake_count(&self) -> usize {
        self.scratch.pending_tile_bake_count()
    }

    /// Prepare the GPU draw buffers for baking pending tile layer `bake_idx` (`0..pending_tile_bake_count()`).
    #[must_use]
    pub fn prepare_tile_bake_frame(&mut self, bake_idx: usize) -> Option<TileBakeFrame<'_>> {
        let font_gen = self.fonts.generation();
        self.scratch.build_tile_bake_frame(
            bake_idx,
            &mut FrameInput {
                doc: &self.sync.view_doc,
                text: &self.sync.text,
                tool: &self.tool,
                peers: &self.peers,
                camera: self.camera,
                viewport: self.viewport,
                dpr: self.dpr,
                active_color: self.prefs.active_color(),
                is_dark: self.is_dark,
                layout: Some((&self.layout_runtime, font_gen)),
                fonts: &self.fonts,
                slug_cache: &mut self.slug_cache,
                media_statuses: &self.media_statuses,
                favicons: &self.favicons,
                paused_widgets: &self.paused_widgets,
                selection: &self.selection,
                hovered_node: self.hovered_node.as_ref(),
                hover_screen: self.hover_screen,
                tool_mode: self.tool_mode,
                input_modality: self.input_modality,
                inline_edit: &self.inline_edit,
                html_in_canvas_enabled: self.host_caps.0,
            },
        )
    }
}
