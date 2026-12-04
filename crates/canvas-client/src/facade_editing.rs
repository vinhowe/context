//! Focus-Swap editing, selection styling, sections, connectors, context menu, and inspection methods on `CanvasClientCore`.

use crate::{CanvasClientCore, sanitize_oklch};
use canvas_engine::MediaAssetStatus;
use canvas_layout::{BuiltInMathLayouter, MathLayouter};
use canvas_math::Vec2;
use canvas_schema::{ConnectorCap, NodeId, TextAlign, TextFont, TextSizing};
use canvas_sync::Utf16Splice;

impl CanvasClientCore {
    pub fn set_dpr(&mut self, dpr: f64) {
        self.engine.set_dpr(dpr);
    }

    pub fn set_html_in_canvas_enabled(&mut self, enabled: bool) {
        self.engine.set_html_in_canvas_enabled(enabled);
    }

    pub fn set_media_asset_status(&mut self, sha256: &str, page_index: Option<u32>, status: &str) {
        if let Some(parsed) = MediaAssetStatus::parse(status) {
            self.engine
                .set_media_asset_status(sha256, page_index, parsed);
        }
    }

    #[must_use]
    pub fn image_assets_json(&self) -> String {
        serde_json::to_string(self.engine.scratch().image_assets())
            .unwrap_or_else(|_| "[]".to_owned())
    }

    #[must_use]
    pub fn image_asset_data_url(&self, texture_id: u32) -> Option<String> {
        self.engine
            .image_asset_data_url(texture_id)
            .map(str::to_owned)
    }

    #[must_use]
    pub fn inspect_viewport_json(&self) -> String {
        serde_json::to_string(&self.engine.inspect_viewport()).unwrap_or_else(|_| "{}".to_owned())
    }

    #[must_use]
    pub fn semantic_tree_json(&self) -> String {
        serde_json::to_string(&self.engine.semantic_tree())
            .unwrap_or_else(|_| r#"{"reading_order":[]}"#.to_owned())
    }

    #[must_use]
    pub fn semantic_hash(&self) -> u64 {
        self.engine.semantic_tree_hash()
    }

    #[must_use]
    pub fn frame_overlay_flags(&self) -> u32 {
        self.engine.frame_overlay_flags()
    }

    #[must_use]
    pub fn export_flight_trace_json(&self) -> String {
        serde_json::to_string(&self.engine.export_flight_trace())
            .unwrap_or_else(|_| "[]".to_owned())
    }

    pub fn begin_editing_at_json(&mut self, screen_x: f64, screen_y: f64) -> String {
        serde_json::to_string(&self.engine.begin_editing_at(Vec2::new(screen_x, screen_y)))
            .unwrap_or_else(|_| "null".to_owned())
    }

    pub fn begin_editing_node_json(&mut self, node_id: &str) -> String {
        serde_json::to_string(&self.engine.begin_editing_node(&NodeId(node_id.to_owned())))
            .unwrap_or_else(|_| "null".to_owned())
    }

    pub fn end_editing(&mut self) {
        self.engine.end_editing();
    }

    #[must_use]
    pub fn active_edit_session_json(&self) -> String {
        serde_json::to_string(&self.engine.active_edit_session())
            .unwrap_or_else(|_| "null".to_owned())
    }

    pub fn apply_text_splice(
        &mut self,
        node_id: &str,
        utf16_range: (usize, usize),
        insert_text: &str,
        next_caret: usize,
    ) -> bool {
        let (utf16_start, utf16_delete_len) = utf16_range;
        self.engine.apply_text_splice(
            &NodeId(node_id.to_owned()),
            &Utf16Splice {
                utf16_start,
                utf16_delete_len,
                insert_text: insert_text.to_owned(),
            },
            next_caret,
        )
    }

    #[must_use]
    pub fn layout_math_json(latex: &str, display_mode: bool) -> String {
        let layouter = BuiltInMathLayouter;
        serde_json::to_string(&layouter.layout_math(latex, display_mode))
            .unwrap_or_else(|_| "{}".to_owned())
    }

    #[must_use]
    pub fn selection_overlay_json(&self) -> String {
        serde_json::to_string(&self.engine.selection_overlay()).unwrap_or_else(|_| "{}".to_owned())
    }

    pub fn set_selection_font(&mut self, font: &str) {
        let parsed = match font {
            "sans" => TextFont::Sans,
            "rounded" => TextFont::Rounded,
            "sketch" => TextFont::Sketch,
            "mono" => TextFont::Mono,
            _ => TextFont::Serif,
        };
        self.engine.set_selection_font(parsed);
    }

    pub fn set_selection_align(&mut self, align: &str) {
        let parsed = match align {
            "center" => TextAlign::Center,
            "right" => TextAlign::Right,
            _ => TextAlign::Left,
        };
        self.engine.set_selection_align(parsed);
    }

    pub fn set_selected_text_sizing(&mut self, sizing: &str) {
        let parsed = match sizing {
            "auto_width" => TextSizing::AutoWidth,
            "auto_height" => TextSizing::AutoHeight,
            "fixed" => TextSizing::Fixed,
            _ => return,
        };
        self.engine.set_selected_text_sizing(parsed);
    }

    pub fn set_selected_text_size(&mut self, size_px: f64) {
        self.engine.set_selected_text_size(size_px);
    }

    pub fn adjust_selection_font_size(&mut self, delta_px: f64) {
        self.engine.adjust_selection_font_size(delta_px);
    }

    pub fn set_selection_ink_color(&mut self, l: f32, c: f32, h: f32) {
        if let Some(clean) = sanitize_oklch(l, c, h, 1.0) {
            self.engine.set_selection_ink_color(clean);
        }
    }

    pub fn adjust_selection_ink_width(&mut self, delta: f32) {
        self.engine.adjust_selection_ink_width(delta);
    }

    #[must_use]
    pub fn visible_sections_json(&self, viewport_w: f64, viewport_h: f64) -> String {
        serde_json::to_string(
            &self
                .engine
                .visible_sections(Vec2::new(viewport_w, viewport_h)),
        )
        .unwrap_or_else(|_| "[]".to_owned())
    }

    pub fn set_section_title(&mut self, node_id: &str, title: &str) -> bool {
        self.engine
            .set_section_title(&NodeId(node_id.to_owned()), title)
    }

    pub fn set_editing_section(&mut self, node_id: Option<&str>) {
        let parsed = node_id
            .filter(|s| !s.is_empty())
            .map(|s| NodeId(s.to_owned()));
        self.engine.set_editing_section(parsed);
    }

    pub fn set_selection_section_fill(&mut self, l: f32, c: f32, h: f32) {
        if let Some(clean) = sanitize_oklch(l, c, h, 0.16) {
            self.engine.set_selection_section_fill(clean);
        }
    }

    pub fn set_selection_connector_color(&mut self, l: f32, c: f32, h: f32) {
        if let Some(clean) = sanitize_oklch(l, c, h, 1.0) {
            self.engine.set_selection_connector_color(clean);
        }
    }

    pub fn adjust_selection_connector_width(&mut self, delta: f32) {
        self.engine.adjust_selection_connector_width(delta);
    }

    pub fn set_selection_connector_caps(&mut self, start_cap: &str, end_cap: &str) {
        let parse_cap = |raw: &str| match raw {
            "arrow" => ConnectorCap::Arrow,
            _ => ConnectorCap::None,
        };
        self.engine
            .set_selection_connector_caps(parse_cap(start_cap), parse_cap(end_cap));
    }

    pub fn cycle_selection_connector_caps(&mut self) {
        self.engine.cycle_selection_connector_caps();
    }

    #[must_use]
    pub fn visible_connectors_json(&self, viewport_w: f64, viewport_h: f64) -> String {
        serde_json::to_string(
            &self
                .engine
                .visible_connectors(Vec2::new(viewport_w, viewport_h)),
        )
        .unwrap_or_else(|_| "[]".to_owned())
    }

    pub fn set_connector_label(&mut self, node_id: &str, label: &str) -> bool {
        self.engine
            .set_connector_label(&NodeId(node_id.to_owned()), label)
    }

    pub fn set_editing_connector(&mut self, node_id: Option<&str>) {
        let parsed = node_id
            .filter(|s| !s.is_empty())
            .map(|s| NodeId(s.to_owned()));
        self.engine.set_editing_connector(parsed);
    }

    #[must_use]
    pub fn hit_test_connector_at(&self, screen_x: f64, screen_y: f64) -> Option<String> {
        self.engine
            .hit_test_connector_at(Vec2::new(screen_x, screen_y))
            .map(|id| id.0)
    }

    pub fn prepare_context_menu_at_json(
        &mut self,
        screen_x: f64,
        screen_y: f64,
        is_apple: bool,
    ) -> String {
        serde_json::to_string(
            &self
                .engine
                .prepare_context_menu_at(Vec2::new(screen_x, screen_y), is_apple),
        )
        .unwrap_or_else(|_| "[]".to_owned())
    }
}
