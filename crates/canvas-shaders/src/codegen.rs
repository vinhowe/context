//! WGSL chunk expansion, Naga validation, MSL compilation, and Web TS emission.

use std::fmt::Write as _;

use naga::back::msl;
use naga::proc::{BoundsCheckPolicies, BoundsCheckPolicy};
use naga::valid::{Capabilities, ValidationFlags, Validator};

use crate::specs::{
    CHUNK_CAMERA, CHUNK_COLOR_MATH, CHUNK_INK_BEZIER, CHUNK_INK_COMMON, CHUNK_SQUIRCLE,
    MetalTarget, SHADER_SPECS, ShaderSpec, TsBundle, build_msl_resource_map,
};

/// One generated file (`repo-relative path` + exact UTF-8 contents).
#[derive(Clone, Debug)]
pub struct GeneratedOutput {
    pub rel_path: String,
    pub content: String,
}

const GENERATED_BANNER: &str =
    "// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.\n";

fn resolve_chunk(spec: &str) -> Result<String, String> {
    let (chunk_name, section) = spec
        .split_once('#')
        .map_or((spec, None), |(c, s)| (c, Some(s)));
    let raw = match chunk_name {
        "color_math" => CHUNK_COLOR_MATH,
        "squircle" => CHUNK_SQUIRCLE,
        "ink_bezier" => CHUNK_INK_BEZIER,
        "camera" => CHUNK_CAMERA,
        "ink_common" => CHUNK_INK_COMMON,
        other => return Err(format!("unknown WGSL include chunk: {other}")),
    };
    let Some(target) = section else {
        return Ok(raw.to_owned());
    };
    let mut active = false;
    let mut out = String::new();
    for line in raw.lines() {
        if let Some(name) = line.trim().strip_prefix("// @section ") {
            active = name.trim() == target;
        } else if active {
            out.push_str(line);
            out.push('\n');
        }
    }
    if out.is_empty() {
        return Err(format!("unknown WGSL include section: {spec}"));
    }
    Ok(out)
}

/// Expand `// @include <chunk>` directives in a WGSL source string.
///
/// # Errors
/// Returns an error if an unknown chunk name is referenced.
pub fn expand_wgsl(source: &str) -> Result<String, String> {
    let mut out = String::with_capacity(source.len() + 2048);
    for line in source.lines() {
        let trimmed = line.trim();
        if let Some(chunk_name) = trimmed.strip_prefix("// @include ") {
            let chunk = resolve_chunk(chunk_name.trim())?;
            out.push_str(&chunk);
            if !chunk.ends_with('\n') {
                out.push('\n');
            }
        } else {
            out.push_str(line);
            out.push('\n');
        }
    }
    Ok(out)
}

/// Parse, validate, and optionally translate one canonical WGSL shader to MSL.
///
/// # Errors
/// Returns an error if chunk expansion, WGSL parsing/validation, or MSL emission fails.
pub fn compile_shader(spec: &ShaderSpec) -> Result<(String, Option<String>), String> {
    let expanded = expand_wgsl(spec.wgsl_source)?;
    let module = naga::front::wgsl::parse_str(&expanded).map_err(|err| {
        format!(
            "WGSL parse error in `{}`:\n{}",
            spec.name,
            err.emit_to_string(&expanded)
        )
    })?;
    let mut validator = Validator::new(ValidationFlags::all(), Capabilities::empty());
    let module_info = validator.validate(&module).map_err(|err| {
        format!(
            "WGSL validation error in `{}`:\n{}",
            spec.name,
            err.emit_to_string(&expanded)
        )
    })?;

    let metal_src = match &spec.metal {
        Some(target) => Some(emit_msl(spec.name, &module, &module_info, target)?),
        None => None,
    };
    Ok((expanded, metal_src))
}

fn is_msl_helper_fn_header(line: &str) -> bool {
    const NON_HELPER_PREFIXES: &[&str] = &[
        " ",
        "\t",
        "//",
        "#",
        "}",
        "using ",
        "struct ",
        "typedef ",
        "constant ",
        "vertex ",
        "fragment ",
        "kernel ",
        "[[",
        "static ",
    ];
    !line.is_empty()
        && line.contains('(')
        && !NON_HELPER_PREFIXES.iter().any(|p| line.starts_with(p))
}

/// Give every non-entry-point MSL helper function internal (`static`) linkage so
/// Xcode `MetalLink` can link all generated `.metal` files into one `default.metallib`
/// without duplicate symbols for shared WGSL chunks or Naga polyfills (`naga_f2u32`, etc.).
fn make_msl_helpers_static(raw_msl: &str) -> String {
    let mut out = String::with_capacity(raw_msl.len() + 256);
    let mut brace_depth: i32 = 0;
    let mut paren_depth: i32 = 0;
    for line in raw_msl.lines() {
        if brace_depth == 0 && paren_depth == 0 && is_msl_helper_fn_header(line) {
            out.push_str("static ");
        }
        out.push_str(line);
        out.push('\n');
        for ch in line.chars() {
            match ch {
                '{' => brace_depth += 1,
                '}' => brace_depth -= 1,
                '(' => paren_depth += 1,
                ')' => paren_depth -= 1,
                _ => {}
            }
        }
    }
    out
}

fn emit_msl(
    name: &str,
    module: &naga::Module,
    module_info: &naga::valid::ModuleInfo,
    target: &MetalTarget,
) -> Result<String, String> {
    let options = msl::Options {
        lang_version: (2, 4),
        per_entry_point_map: build_msl_resource_map(target),
        fake_missing_bindings: false,
        bounds_check_policies: BoundsCheckPolicies {
            index: BoundsCheckPolicy::Unchecked,
            buffer: BoundsCheckPolicy::Unchecked,
            image_load: BoundsCheckPolicy::Unchecked,
            binding_array: BoundsCheckPolicy::Unchecked,
        },
        zero_initialize_workgroup_memory: false,
        force_loop_bounding: false,
        ..Default::default()
    };
    let pipeline_options = msl::PipelineOptions::default();
    let (raw_msl, translation_info) =
        msl::write_string(module, module_info, &options, &pipeline_options)
            .map_err(|err| format!("MSL emit error in `{name}`: {err}"))?;
    for (idx, ep_res) in translation_info.entry_point_names.iter().enumerate() {
        if let Err(err) = ep_res {
            return Err(format!("MSL entry point #{idx} error in `{name}`: {err}"));
        }
    }
    let scoped_msl = make_msl_helpers_static(&raw_msl);
    let mut out = String::with_capacity(scoped_msl.len() + 128);
    out.push_str(GENERATED_BANNER);
    let _ = writeln!(out, "// Source: crates/canvas-shaders/wgsl/{name}.wgsl");
    out.push_str(&scoped_msl);
    Ok(out)
}

fn format_ts_template_body(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 64);
    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some(chunk_name) = trimmed.strip_prefix("// @include ") {
            match chunk_name.trim() {
                "color_math" => {
                    let _ = writeln!(out, "${{COLOR_MATH_WGSL}}");
                }
                "squircle" => {
                    let _ = writeln!(out, "${{SD_ROUND_BOX_WGSL}}");
                }
                "ink_bezier" => {
                    let _ = writeln!(out, "${{SD_QUAD_BEZIER_WGSL}}");
                }
                other => {
                    if let Ok(expanded) = resolve_chunk(other) {
                        out.push_str(&format_ts_template_body(&expanded));
                    }
                }
            }
        } else {
            let escaped = line
                .replace('\\', "\\\\")
                .replace('`', "\\`")
                .replace("${", "\\${");
            out.push_str(&escaped);
            out.push('\n');
        }
    }
    out
}

fn emit_ts_chunk_export(out: &mut String, name: &str, source: &str) {
    let _ = writeln!(out, "export const {name} = /* wgsl */ `");
    out.push_str(&format_ts_template_body(source));
    out.push_str("`;\n\n");
}

fn emit_ts_chunks_file() -> GeneratedOutput {
    let mut out = String::from(GENERATED_BANNER);
    out.push_str("// Shared WGSL shader chunks (validated by Naga).\n\n");
    emit_ts_chunk_export(&mut out, "COLOR_MATH_WGSL", CHUNK_COLOR_MATH);
    emit_ts_chunk_export(&mut out, "SD_ROUND_BOX_WGSL", CHUNK_SQUIRCLE);
    emit_ts_chunk_export(&mut out, "SD_QUAD_BEZIER_WGSL", CHUNK_INK_BEZIER);
    GeneratedOutput {
        rel_path: "apps/canvas-web/src/lib/gpu/generated-shader-chunks.ts".to_owned(),
        content: out.trim_end().to_owned() + "\n",
    }
}

fn emit_ts_bundle_file(bundle: TsBundle, rel_path: &str, imports: Option<&str>) -> GeneratedOutput {
    let mut out = String::from(GENERATED_BANNER);
    if let Some(imp) = imports {
        out.push_str(imp);
        out.push('\n');
    }
    out.push('\n');
    for spec in SHADER_SPECS.iter().filter(|s| s.ts_bundle == bundle) {
        emit_ts_chunk_export(&mut out, spec.ts_const_name, spec.wgsl_source);
    }
    GeneratedOutput {
        rel_path: rel_path.to_owned(),
        content: out.trim_end().to_owned() + "\n",
    }
}

/// Validate all canonical WGSL shaders and generate all Web TS and iPad Metal outputs.
///
/// # Errors
/// Returns an error if any canonical WGSL module fails validation or MSL emission.
pub fn generate_all() -> Result<Vec<GeneratedOutput>, String> {
    let mut outputs = Vec::with_capacity(SHADER_SPECS.len() + 7);
    for spec in SHADER_SPECS {
        let (_expanded, maybe_msl) = compile_shader(spec)?;
        if let (Some(target), Some(msl_src)) = (&spec.metal, maybe_msl) {
            outputs.push(GeneratedOutput {
                rel_path: target.output_rel_path.to_owned(),
                content: msl_src,
            });
        }
    }
    outputs.push(emit_ts_chunks_file());
    outputs.push(emit_ts_bundle_file(
        TsBundle::Core,
        "apps/canvas-web/src/lib/gpu/generated-core-shaders.ts",
        Some("import { COLOR_MATH_WGSL, SD_QUAD_BEZIER_WGSL, SD_ROUND_BOX_WGSL } from \"./generated-shader-chunks.ts\";"),
    ));
    outputs.push(emit_ts_bundle_file(
        TsBundle::Overlay,
        "apps/canvas-web/src/lib/gpu/generated-overlay-shaders.ts",
        Some("import { COLOR_MATH_WGSL, SD_QUAD_BEZIER_WGSL } from \"./generated-shader-chunks.ts\";"),
    ));
    outputs.push(emit_ts_bundle_file(
        TsBundle::Slug,
        "apps/canvas-web/src/lib/gpu/generated-slug-shader.ts",
        Some("import { COLOR_MATH_WGSL } from \"./generated-shader-chunks.ts\";"),
    ));
    outputs.push(emit_ts_bundle_file(
        TsBundle::Image,
        "apps/canvas-web/src/lib/gpu/generated-image-shader.ts",
        Some(
            "import { COLOR_MATH_WGSL, SD_ROUND_BOX_WGSL } from \"./generated-shader-chunks.ts\";",
        ),
    ));
    outputs.push(emit_ts_bundle_file(
        TsBundle::ToolbarBake,
        "apps/canvas-web/src/lib/gpu/generated-toolbar-bake-shader.ts",
        None,
    ));
    outputs.push(emit_ts_bundle_file(
        TsBundle::ToolbarMesh,
        "apps/canvas-web/src/lib/gpu/generated-toolbar-mesh-shader.ts",
        None,
    ));
    Ok(outputs)
}
