//! Declarative shader specifications mapping canonical WGSL modules to iPad Metal outputs.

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
    pub file_name: &'static str,
    pub entry_points: &'static [EntryPointBindings],
}

/// One canonical WGSL shader module.
#[derive(Clone, Copy, Debug)]
pub struct ShaderSpec {
    pub name: &'static str,
    pub wgsl_source: &'static str,
    pub metal: Option<MetalTarget>,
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

macro_rules! shader_spec {
    // Conventional `<name>_vs` + `<name>_fs` pair.
    ($name:literal, $metal:literal, vs: [$($vs:expr),* $(,)?], fs: [$($fs:expr),* $(,)?]) => {
        shader_spec!(
            $name,
            $metal,
            [
                (concat!($name, "_vs"), [$($vs),*]),
                (concat!($name, "_fs"), [$($fs),*]),
            ]
        )
    };
    // General multi-entry-point form (e.g., toolbar shaders with compute / shadow passes).
    ($name:literal, $metal:literal, [$(($ep:expr, [$($b:expr),* $(,)?])),* $(,)?]) => {
        ShaderSpec {
            name: $name,
            wgsl_source: include_str!(concat!("../wgsl/", $name, ".wgsl")),
            metal: Some(MetalTarget {
                file_name: concat!("Generated", $metal, "Shader.metal"),
                entry_points: &[$(
                    EntryPointBindings {
                        entry_point: $ep,
                        bindings: &[$($b),*],
                    }
                ),*],
            }),
        }
    };
}

pub const SHADER_SPECS: &[ShaderSpec] = &[
    shader_spec!("grid", "Grid", vs: [buf(0, 0, 0)], fs: [buf(0, 0, 0)]),
    shader_spec!("rect", "Rect", vs: [buf(0, 0, 0), buf(0, 1, 1)], fs: []),
    shader_spec!("ink", "Ink", vs: [buf(0, 0, 0), buf(0, 1, 1)], fs: []),
    shader_spec!(
        "ink_atlas",
        "InkAtlas",
        vs: [buf(0, 0, 0), buf(0, 1, 1), buf(0, 2, 2)],
        fs: []
    ),
    shader_spec!("reticle", "Reticle", vs: [buf(0, 0, 0), buf(0, 1, 1)], fs: []),
    shader_spec!(
        "composite",
        "Composite",
        vs: [buf(0, 0, 0)],
        fs: [tex(0, 1, 0), samp(0, 2, 0)]
    ),
    shader_spec!(
        "tile_composite",
        "TileComposite",
        vs: [buf(0, 0, 0), buf(0, 1, 1)],
        fs: [tex(0, 2, 0), samp(0, 3, 0)]
    ),
    shader_spec!(
        "slug",
        "Slug",
        vs: [buf(0, 0, 0), buf(0, 1, 1)],
        fs: [buf(0, 2, 1), buf(0, 3, 2)]
    ),
    shader_spec!(
        "image",
        "Image",
        vs: [buf(0, 0, 0), buf(0, 1, 1)],
        fs: [buf(0, 0, 0), buf(0, 2, 1), tex(1, 0, 0), samp(1, 1, 0)]
    ),
    shader_spec!(
        "toolbar_3d_bake",
        "Toolbar3DBake",
        [
            ("vs_toolbar_bake", [buf(0, 2, 2)]),
            (
                "fs_toolbar_bake_shadow",
                [buf(0, 0, 0), buf(0, 1, 1), buf(0, 2, 2)]
            ),
            (
                "cs_toolbar_bake_verts",
                [buf(0, 0, 0), buf(0, 1, 1), buf(1, 0, 2), buf(1, 1, 3)]
            ),
        ]
    ),
    shader_spec!(
        "toolbar_3d_mesh",
        "Toolbar3DMesh",
        [
            ("vs_toolbar_shadow", [buf(0, 0, 0)]),
            (
                "fs_toolbar_shadow",
                [buf(0, 0, 0), buf(0, 1, 1), tex(0, 2, 0), samp(0, 3, 0)]
            ),
            ("vs_toolbar_mesh", [buf(0, 4, 0), buf(0, 0, 1)]),
            ("fs_toolbar_mesh", [buf(0, 0, 0), buf(0, 1, 1)]),
        ]
    ),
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
