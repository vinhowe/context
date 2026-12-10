//! Declarative shader specifications mapping canonical WGSL modules to Web TS and iPad Metal outputs.

use naga::ResourceBinding;
use naga::back::msl::{BindSamplerTarget, BindTarget, EntryPointResourceMap, EntryPointResources};

/// Binding kind for one `(group, binding)` resource slot in Metal.
#[derive(Clone, Copy, Debug)]
pub enum MetalSlot {
    Buffer(u8),
    Texture(u8),
    Sampler(u8),
}

/// One `(group, binding) -> MetalSlot` entry in a single entry point's resource map.
#[derive(Clone, Copy, Debug)]
pub struct BindingSpec {
    pub group: u32,
    pub binding: u32,
    pub slot: MetalSlot,
}

/// Resource bindings required by one Metal entry point.
#[derive(Clone, Copy, Debug)]
pub struct EntryPointBindings {
    pub entry_point: &'static str,
    pub bindings: &'static [BindingSpec],
}

/// Target Metal file configuration for a shared WGSL shader.
#[derive(Clone, Copy, Debug)]
pub struct MetalTarget {
    pub output_rel_path: &'static str,
    pub entry_points: &'static [EntryPointBindings],
}

/// One canonical WGSL shader module.
#[derive(Clone, Copy, Debug)]
pub struct ShaderSpec {
    pub name: &'static str,
    pub wgsl_source: &'static str,
    pub ts_const_name: &'static str,
    pub ts_bundle: TsBundle,
    pub metal: Option<MetalTarget>,
}

/// Which generated Web TS file receives this shader export (keeps every file well under 450 lines).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TsBundle {
    Core,
    Overlay,
    Slug,
    Image,
    ToolbarBake,
    ToolbarMesh,
}

pub const CHUNK_COLOR_MATH: &str = include_str!("../wgsl/chunks/color_math.wgsl");
pub const CHUNK_SQUIRCLE: &str = include_str!("../wgsl/chunks/squircle.wgsl");
pub const CHUNK_INK_BEZIER: &str = include_str!("../wgsl/chunks/ink_bezier.wgsl");
pub const CHUNK_CAMERA: &str = include_str!("../wgsl/chunks/camera.wgsl");
pub const CHUNK_INK_COMMON: &str = include_str!("../wgsl/chunks/ink_common.wgsl");

const fn buf(group: u32, binding: u32, slot: u8) -> BindingSpec {
    BindingSpec {
        group,
        binding,
        slot: MetalSlot::Buffer(slot),
    }
}

const fn tex(group: u32, binding: u32, slot: u8) -> BindingSpec {
    BindingSpec {
        group,
        binding,
        slot: MetalSlot::Texture(slot),
    }
}

const fn samp(group: u32, binding: u32, slot: u8) -> BindingSpec {
    BindingSpec {
        group,
        binding,
        slot: MetalSlot::Sampler(slot),
    }
}

pub const SHADER_SPECS: &[ShaderSpec] = &[
    ShaderSpec {
        name: "grid",
        wgsl_source: include_str!("../wgsl/grid.wgsl"),
        ts_const_name: "GRID_WGSL",
        ts_bundle: TsBundle::Core,
        metal: Some(MetalTarget {
            output_rel_path: "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedGridShader.metal",
            entry_points: &[
                EntryPointBindings {
                    entry_point: "grid_vs",
                    bindings: &[buf(0, 0, 0)],
                },
                EntryPointBindings {
                    entry_point: "grid_fs",
                    bindings: &[buf(0, 0, 0)],
                },
            ],
        }),
    },
    ShaderSpec {
        name: "rect",
        wgsl_source: include_str!("../wgsl/rect.wgsl"),
        ts_const_name: "RECT_WGSL",
        ts_bundle: TsBundle::Core,
        metal: Some(MetalTarget {
            output_rel_path: "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedRectShader.metal",
            entry_points: &[
                EntryPointBindings {
                    entry_point: "rect_vs",
                    bindings: &[buf(0, 0, 0), buf(0, 1, 1)],
                },
                EntryPointBindings {
                    entry_point: "rect_fs",
                    bindings: &[],
                },
            ],
        }),
    },
    ShaderSpec {
        name: "ink",
        wgsl_source: include_str!("../wgsl/ink.wgsl"),
        ts_const_name: "INK_WGSL",
        ts_bundle: TsBundle::Core,
        metal: Some(MetalTarget {
            output_rel_path: "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedInkShader.metal",
            entry_points: &[
                EntryPointBindings {
                    entry_point: "ink_vs",
                    bindings: &[buf(0, 0, 0), buf(0, 1, 1)],
                },
                EntryPointBindings {
                    entry_point: "ink_fs",
                    bindings: &[],
                },
            ],
        }),
    },
    ShaderSpec {
        name: "ink_atlas",
        wgsl_source: include_str!("../wgsl/ink_atlas.wgsl"),
        ts_const_name: "INK_ATLAS_WGSL",
        ts_bundle: TsBundle::Overlay,
        metal: Some(MetalTarget {
            output_rel_path: "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedInkAtlasShader.metal",
            entry_points: &[
                EntryPointBindings {
                    entry_point: "ink_atlas_vs",
                    bindings: &[buf(0, 0, 0), buf(0, 1, 1), buf(0, 2, 2)],
                },
                EntryPointBindings {
                    entry_point: "ink_atlas_fs",
                    bindings: &[],
                },
            ],
        }),
    },
    ShaderSpec {
        name: "reticle",
        wgsl_source: include_str!("../wgsl/reticle.wgsl"),
        ts_const_name: "RETICLE_WGSL",
        ts_bundle: TsBundle::Overlay,
        metal: Some(MetalTarget {
            output_rel_path: "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedReticleShader.metal",
            entry_points: &[
                EntryPointBindings {
                    entry_point: "reticle_vs",
                    bindings: &[buf(0, 0, 0), buf(0, 1, 1)],
                },
                EntryPointBindings {
                    entry_point: "reticle_fs",
                    bindings: &[],
                },
            ],
        }),
    },
    ShaderSpec {
        name: "composite",
        wgsl_source: include_str!("../wgsl/composite.wgsl"),
        ts_const_name: "COMPOSITE_WGSL",
        ts_bundle: TsBundle::Overlay,
        metal: Some(MetalTarget {
            output_rel_path: "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedCompositeShader.metal",
            entry_points: &[
                EntryPointBindings {
                    entry_point: "composite_vs",
                    bindings: &[buf(0, 0, 0)],
                },
                EntryPointBindings {
                    entry_point: "composite_fs",
                    bindings: &[tex(0, 1, 0), samp(0, 2, 0)],
                },
            ],
        }),
    },
    ShaderSpec {
        name: "tile_composite",
        wgsl_source: include_str!("../wgsl/tile_composite.wgsl"),
        ts_const_name: "TILE_COMPOSITE_WGSL",
        ts_bundle: TsBundle::Overlay,
        metal: Some(MetalTarget {
            output_rel_path: "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedTileCompositeShader.metal",
            entry_points: &[
                EntryPointBindings {
                    entry_point: "tile_composite_vs",
                    bindings: &[buf(0, 0, 0), buf(0, 1, 1)],
                },
                EntryPointBindings {
                    entry_point: "tile_composite_fs",
                    bindings: &[tex(0, 2, 0), samp(0, 3, 0)],
                },
            ],
        }),
    },
    ShaderSpec {
        name: "slug",
        wgsl_source: include_str!("../wgsl/slug.wgsl"),
        ts_const_name: "SLUG_WGSL",
        ts_bundle: TsBundle::Slug,
        metal: Some(MetalTarget {
            output_rel_path: "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedSlugShader.metal",
            entry_points: &[
                EntryPointBindings {
                    entry_point: "slug_vs",
                    bindings: &[buf(0, 0, 0), buf(0, 1, 1)],
                },
                EntryPointBindings {
                    entry_point: "slug_fs",
                    bindings: &[buf(0, 2, 1), buf(0, 3, 2)],
                },
            ],
        }),
    },
    ShaderSpec {
        name: "image",
        wgsl_source: include_str!("../wgsl/image.wgsl"),
        ts_const_name: "IMAGE_WGSL",
        ts_bundle: TsBundle::Image,
        metal: Some(MetalTarget {
            output_rel_path: "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedImageShader.metal",
            entry_points: &[
                EntryPointBindings {
                    entry_point: "image_vs",
                    bindings: &[buf(0, 0, 0), buf(0, 1, 1)],
                },
                EntryPointBindings {
                    entry_point: "image_fs",
                    bindings: &[buf(0, 0, 0), buf(0, 2, 1), tex(1, 0, 0), samp(1, 1, 0)],
                },
            ],
        }),
    },
    ShaderSpec {
        name: "toolbar_3d_bake",
        wgsl_source: include_str!("../wgsl/toolbar_3d_bake.wgsl"),
        ts_const_name: "WGSL_TOOLBAR_BAKE",
        ts_bundle: TsBundle::ToolbarBake,
        metal: Some(MetalTarget {
            output_rel_path: "apps/canvas-ipad/Sources/Toolbar3D/GeneratedToolbar3DBakeShader.metal",
            entry_points: &[
                EntryPointBindings {
                    entry_point: "vs_toolbar_bake",
                    bindings: &[buf(0, 2, 2)],
                },
                EntryPointBindings {
                    entry_point: "fs_toolbar_bake_shadow",
                    bindings: &[buf(0, 0, 0), buf(0, 1, 1), buf(0, 2, 2)],
                },
                EntryPointBindings {
                    entry_point: "cs_toolbar_bake_verts",
                    bindings: &[buf(0, 0, 0), buf(0, 1, 1), buf(1, 0, 2), buf(1, 1, 3)],
                },
            ],
        }),
    },
    ShaderSpec {
        name: "toolbar_3d_mesh",
        wgsl_source: include_str!("../wgsl/toolbar_3d_mesh.wgsl"),
        ts_const_name: "WGSL_TOOLBAR_MESH",
        ts_bundle: TsBundle::ToolbarMesh,
        metal: Some(MetalTarget {
            output_rel_path: "apps/canvas-ipad/Sources/Toolbar3D/GeneratedToolbar3DMeshShader.metal",
            entry_points: &[
                EntryPointBindings {
                    entry_point: "vs_toolbar_shadow",
                    bindings: &[buf(0, 0, 0)],
                },
                EntryPointBindings {
                    entry_point: "fs_toolbar_shadow",
                    bindings: &[buf(0, 0, 0), buf(0, 1, 1), tex(0, 2, 0), samp(0, 3, 0)],
                },
                EntryPointBindings {
                    entry_point: "vs_toolbar_mesh",
                    bindings: &[buf(0, 4, 0), buf(0, 0, 1)],
                },
                EntryPointBindings {
                    entry_point: "fs_toolbar_mesh",
                    bindings: &[buf(0, 0, 0), buf(0, 1, 1)],
                },
            ],
        }),
    },
];

/// Build Naga's `EntryPointResourceMap` for a `MetalTarget`.
#[must_use]
pub fn build_msl_resource_map(target: &MetalTarget) -> EntryPointResourceMap {
    let mut map = EntryPointResourceMap::new();
    for ep in target.entry_points {
        let mut res = EntryPointResources {
            sizes_buffer: Some(30),
            ..Default::default()
        };
        for b in ep.bindings {
            let bind_target = match b.slot {
                MetalSlot::Buffer(slot) => BindTarget {
                    buffer: Some(slot),
                    ..Default::default()
                },
                MetalSlot::Texture(slot) => BindTarget {
                    texture: Some(slot),
                    ..Default::default()
                },
                MetalSlot::Sampler(slot) => BindTarget {
                    sampler: Some(BindSamplerTarget::Resource(slot)),
                    ..Default::default()
                },
            };
            res.resources.insert(
                ResourceBinding {
                    group: b.group,
                    binding: b.binding,
                },
                bind_target,
            );
        }
        map.insert(ep.entry_point.to_owned(), res);
    }
    map
}
