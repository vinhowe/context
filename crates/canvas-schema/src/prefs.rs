use canvas_math::Oklch;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Eraser behavior matching `GoodNotes`: precision vector split vs. whole continuous stroke removal.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EraserMode {
    #[default]
    VectorSplit,
    WholeStroke,
}

impl EraserMode {
    #[must_use]
    pub const fn to_u8(self) -> u8 {
        match self {
            Self::VectorSplit => 0,
            Self::WholeStroke => 1,
        }
    }

    #[must_use]
    pub const fn from_u8(v: u8) -> Self {
        if v == 1 {
            Self::WholeStroke
        } else {
            Self::VectorSplit
        }
    }
}

const fn default_highlighter_presets() -> [f32; 3] {
    [16.0, 24.0, 40.0]
}

const fn default_active_highlighter_preset() -> u8 {
    1
}

/// Sync-ready per-user drawing & eraser tool preferences (presets + custom OKLCH palette).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolPreferences {
    pub pen_presets: [f32; 3],
    pub active_pen_preset: u8,
    #[serde(default = "default_highlighter_presets")]
    pub highlighter_presets: [f32; 3],
    #[serde(default = "default_active_highlighter_preset")]
    pub active_highlighter_preset: u8,
    pub eraser_presets: [f32; 3],
    pub active_eraser_preset: u8,
    pub eraser_mode: EraserMode,
    pub color_presets: Vec<Oklch>,
    pub active_color_index: usize,
    /// Optional user keybind overrides (`action_id -> chord`, e.g. `"tool.ink" -> "M"`).
    #[serde(default)]
    pub keybind_overrides: BTreeMap<String, String>,
    /// Per-user modal Vim editing preference (defaults `false` so share-link guests stay in standard mode).
    #[serde(default)]
    pub vim_mode: bool,
}

impl Default for ToolPreferences {
    fn default() -> Self {
        Self {
            pen_presets: [2.0, 4.0, 8.0],
            active_pen_preset: 1,
            highlighter_presets: default_highlighter_presets(),
            active_highlighter_preset: default_active_highlighter_preset(),
            eraser_presets: [8.0, 16.0, 32.0],
            active_eraser_preset: 1,
            eraser_mode: EraserMode::VectorSplit,
            // Perceptual OKLCH starter palette with clear contrast on both light and dark canvases
            color_presets: vec![
                Oklch::new(0.62, 0.19, 255.0, 1.0), // Cobalt
                Oklch::new(0.54, 0.0, 0.0, 1.0),    // Neutral Graphite
                Oklch::new(0.62, 0.21, 25.0, 1.0),  // Vermilion
                Oklch::new(0.64, 0.17, 155.0, 1.0), // Emerald
                Oklch::new(0.74, 0.16, 78.0, 1.0),  // Amber
            ],
            active_color_index: 0,
            keybind_overrides: BTreeMap::new(),
            vim_mode: false,
        }
    }
}

impl ToolPreferences {
    pub const MIN_PEN_WIDTH: f32 = 1.0;
    pub const MAX_PEN_WIDTH: f32 = 24.0;
    pub const MIN_HIGHLIGHTER_WIDTH: f32 = 8.0;
    pub const MAX_HIGHLIGHTER_WIDTH: f32 = 64.0;
    pub const HIGHLIGHTER_ALPHA: f32 = 0.55;
    pub const MIN_ERASER_RADIUS: f32 = 4.0;
    pub const MAX_ERASER_RADIUS: f32 = 64.0;

    #[must_use]
    pub fn active_pen_width(&self) -> f32 {
        let idx = usize::from(self.active_pen_preset).min(2);
        self.pen_presets.get(idx).copied().unwrap_or(4.0)
    }

    #[must_use]
    pub fn active_highlighter_width(&self) -> f32 {
        let idx = usize::from(self.active_highlighter_preset).min(2);
        self.highlighter_presets.get(idx).copied().unwrap_or(24.0)
    }

    #[must_use]
    pub fn active_highlighter_color(&self) -> Oklch {
        let base = self.active_color();
        Oklch::new(base.l, base.c, base.h, Self::HIGHLIGHTER_ALPHA)
    }

    /// Resolve active `(color, base_width)` for either Pen (`false`) or translucent Highlighter (`true`).
    #[must_use]
    pub fn active_brush(&self, is_highlighter: bool) -> (Oklch, f32) {
        if is_highlighter {
            (
                self.active_highlighter_color(),
                self.active_highlighter_width(),
            )
        } else {
            (self.active_color(), self.active_pen_width())
        }
    }

    pub fn select_highlighter_preset(&mut self, index: u8) {
        self.active_highlighter_preset = index.min(2);
    }

    pub fn set_highlighter_preset_width(&mut self, index: u8, width: f32) {
        if !width.is_finite() {
            return;
        }
        if let Some(slot) = self.highlighter_presets.get_mut(usize::from(index)) {
            *slot = width.clamp(Self::MIN_HIGHLIGHTER_WIDTH, Self::MAX_HIGHLIGHTER_WIDTH);
        }
    }

    pub fn nudge_brush_size(&mut self, tool: u8, dir: f32) {
        match tool {
            1 => {
                let slot = self.active_pen_preset;
                self.set_pen_preset_width(slot, self.active_pen_width() + dir * 1.5);
            }
            2 => {
                let slot = self.active_eraser_preset;
                self.set_eraser_preset_radius(slot, self.active_eraser_radius() + dir * 4.0);
            }
            9 => {
                let slot = self.active_highlighter_preset;
                self.set_highlighter_preset_width(
                    slot,
                    self.active_highlighter_width() + dir * 4.0,
                );
            }
            _ => {}
        }
    }

    #[must_use]
    pub fn active_eraser_radius(&self) -> f32 {
        let idx = usize::from(self.active_eraser_preset).min(2);
        self.eraser_presets.get(idx).copied().unwrap_or(16.0)
    }

    #[must_use]
    pub fn active_color(&self) -> Oklch {
        self.color_presets
            .get(self.active_color_index)
            .copied()
            .filter(|c| c.l.is_finite() && c.c.is_finite() && c.h.is_finite() && c.a.is_finite())
            .map_or(Oklch::new(0.62, 0.19, 255.0, 1.0), |c| {
                Oklch::new(
                    c.l.clamp(0.0, 1.0),
                    c.c.clamp(0.0, 1.0),
                    c.h.rem_euclid(360.0),
                    c.a.clamp(0.0, 1.0),
                )
            })
    }

    pub fn select_pen_preset(&mut self, index: u8) {
        self.active_pen_preset = index.min(2);
    }

    pub fn set_pen_preset_width(&mut self, index: u8, width: f32) {
        if !width.is_finite() {
            return;
        }
        if let Some(slot) = self.pen_presets.get_mut(usize::from(index)) {
            *slot = width.clamp(Self::MIN_PEN_WIDTH, Self::MAX_PEN_WIDTH);
        }
    }

    pub fn select_eraser_preset(&mut self, index: u8) {
        self.active_eraser_preset = index.min(2);
    }

    pub fn set_eraser_preset_radius(&mut self, index: u8, radius: f32) {
        if !radius.is_finite() {
            return;
        }
        if let Some(slot) = self.eraser_presets.get_mut(usize::from(index)) {
            *slot = radius.clamp(Self::MIN_ERASER_RADIUS, Self::MAX_ERASER_RADIUS);
        }
    }

    pub fn select_color(&mut self, index: usize) {
        if index < self.color_presets.len() {
            self.active_color_index = index;
        }
    }

    pub fn add_color(&mut self, color: Oklch) -> usize {
        if !(color.l.is_finite()
            && color.c.is_finite()
            && color.h.is_finite()
            && color.a.is_finite())
        {
            return self.active_color_index;
        }
        let clean = Oklch::new(
            color.l.clamp(0.0, 1.0),
            color.c.clamp(0.0, 1.0),
            color.h.rem_euclid(360.0),
            color.a.clamp(0.0, 1.0),
        );
        self.color_presets.push(clean);
        let idx = self.color_presets.len().saturating_sub(1);
        self.active_color_index = idx;
        idx
    }
}
